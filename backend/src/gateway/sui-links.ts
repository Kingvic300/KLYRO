/**
 * Claim links on Sui, on the zkSend contract that Slush's own links use, so a link opens in Klyro or in Slush. The coins sit in a bag
 * under the link's address: the first claim empties and deletes it, so there is never a second one. Klyro's sponsor pays the gas.
 */
import { SUI_LINKS } from '@klyro/sdk/verify/sui'
import { bcs } from '@mysten/sui/bcs'
import { Transaction, coinWithBalance } from '@mysten/sui/transactions'
import { deriveDynamicFieldID, normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils'
import { bad, unavailable } from '../exception/errors'
import { COIN, type SuiNet } from './sui'

const GAS_BUDGET = 30_000_000n
const FieldStruct = bcs.struct('Field', { id: bcs.Address, name: bcs.Address, value: bcs.struct('ZkBag', { id: bcs.Address, owner: bcs.Address, item_ids: bcs.vector(bcs.Address) }) })
const CoinStruct = bcs.struct('Coin', { id: bcs.Address, balance: bcs.u64() })

const contract = (n: SuiNet) => {
  if (n.name === 'devnet') throw unavailable('Claim links are not available on this Sui network.', 'not_configured')
  return SUI_LINKS[n.name]
}

/** Klyro's sponsor pays: refused early, in words, when it can't. */
async function sponsored(n: SuiNet, sender: string) {
  const { balance } = await n.client.getBalance({ owner: n.sponsor.toSuiAddress(), coinType: COIN.SUI.type })
  if (BigInt(balance.balance) < GAS_BUDGET) throw unavailable('Klyro cannot pay Sui gas right now. Try again later.', 'sponsor_empty')
  const tx = new Transaction()
  tx.setSender(sender)
  tx.setGasOwner(n.sponsor.toSuiAddress())
  tx.setGasBudget(GAS_BUDGET)
  return tx
}

/** Puts `amount` in a new link for `link` (the address of the link's key), and pays Klyro's fee from the same coin. */
export async function buildLink(n: SuiNet, sender: string, link: string, asset: 'SUI' | 'USDC', amount: bigint, fee?: { to: string; amount: bigint }) {
  const L = contract(n)
  const type = asset === 'SUI' ? COIN.SUI.type : n.usdc
  const total = amount + (fee?.amount ?? 0n)
  const { balance } = await n.client.getBalance({ owner: sender, coinType: type })
  if (BigInt(balance.balance) < total) throw bad(`Not enough ${asset} in this account.`, 'balance')
  const tx = await sponsored(n, sender)
  const coin = tx.add(coinWithBalance({ type, balance: total, useGasCoin: false }))
  const paid = fee ? tx.splitCoins(coin, [fee.amount])[0] : null
  tx.moveCall({ target: `${L.package}::zk_bag::new`, arguments: [tx.object(L.store), tx.pure.address(link)] })
  tx.moveCall({ target: `${L.package}::zk_bag::add`, typeArguments: [`0x2::coin::Coin<${type}>`], arguments: [tx.object(L.store), tx.pure.address(link), coin] })
  if (fee && paid) tx.transferObjects([paid], fee.to)
  return tx.build({ client: n.client })
}

export interface LinkBag {
  owner: string
  coins: { objectId: string; version: string; digest: string; type: string; coinType: string; amount: bigint }[]
}

/** What is in a link now; null once it was claimed or taken back. A node that can't answer throws: never read as "claimed". */
export async function readLink(n: SuiNet, link: string): Promise<LinkBag | null> {
  const L = contract(n)
  const id = deriveDynamicFieldID(L.table, 'address', bcs.Address.serialize(link).toBytes())
  const [field] = (await n.client.getObjects({ objectIds: [id], include: { content: true } })).objects
  if (!field || field instanceof Error) {
    if ((field as { reason?: string } | undefined)?.reason === 'notFound') return null
    throw unavailable('Sui did not answer. Try again in a moment.', 'sui_unavailable')
  }
  const bag = FieldStruct.parse(field.content!).value
  const { objects } = bag.item_ids.length ? await n.client.getObjects({ objectIds: bag.item_ids, include: { content: true } }) : { objects: [] }
  const coins = objects.map((o) => {
    if (o instanceof Error) throw unavailable('Sui did not answer. Try again in a moment.', 'sui_unavailable')
    const coinType = /^0x0*2::coin::Coin<(.+)>$/.exec(normalizeStructTag(o.type))?.[1]
    if (!coinType) throw bad('This link holds something other than coins. Open it in Slush.', 'not_coins')
    return { objectId: o.objectId, version: o.version, digest: o.digest, type: o.type, coinType, amount: BigInt(CoinStruct.parse(o.content!).balance) }
  })
  return { owner: normalizeSuiAddress(bag.owner), coins }
}

/** Empties a link into `to`: signed by the link's key, or (`reclaim`) by the account that made it. */
export async function buildClaim(n: SuiNet, link: string, bag: LinkBag, to: string, reclaim?: { sender: string }) {
  const L = contract(n)
  const tx = await sponsored(n, reclaim?.sender ?? link)
  const store = tx.object(L.store)
  const [b, proof] = reclaim
    ? tx.moveCall({ target: `${L.package}::zk_bag::reclaim`, arguments: [store, tx.pure.address(link)] })
    : tx.moveCall({ target: `${L.package}::zk_bag::init_claim`, arguments: [store] })
  for (const c of bag.coins) {
    const coin = tx.moveCall({ target: `${L.package}::zk_bag::claim`, typeArguments: [c.type], arguments: [b!, proof!, tx.receivingRef({ objectId: c.objectId, version: c.version, digest: c.digest })] })
    tx.moveCall({ target: '0x2::coin::send_funds', typeArguments: [c.coinType], arguments: [coin, tx.pure.address(to)] })
  }
  tx.moveCall({ target: `${L.package}::zk_bag::finalize`, arguments: [b!, proof!] })
  return tx.build({ client: n.client })
}
