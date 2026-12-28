/**
 * Sui's address aliases (0x2::address_alias): an address can name other addresses that sign for it. Klyro uses it to
 * keep a wallet's Sui address when its devices change: the kept address names the account of the wallet's keys now, and only that one,
 * or that one and the wallet's recovery code.
 */
import { SUI_ALIAS_STATE, suiAliasesId } from '@klyro/sdk/verify/sui'
import { bcs } from '@mysten/sui/bcs'
import { Transaction, coinWithBalance } from '@mysten/sui/transactions'
import { normalizeSuiAddress } from '@mysten/sui/utils'
import { unavailable } from '../exception/errors'
import { COIN, type SuiNet } from './sui'

const GAS_BUDGET = 20_000_000n
const AliasesStruct = bcs.struct('AddressAliases', { id: bcs.Address, aliases: bcs.struct('VecSet', { contents: bcs.vector(bcs.Address) }) })

/** Who signs for `address` instead of its own keys; null while it has no aliases. A node that can't answer throws: never read as "none". */
export async function aliasesOf(n: SuiNet, address: string): Promise<string[] | null> {
  const [o] = (await n.client.getObjects({ objectIds: [suiAliasesId(address)], include: { content: true } })).objects
  if (!o || o instanceof Error) {
    if ((o as { reason?: string } | undefined)?.reason === 'notFound') return null
    throw unavailable('Sui did not answer. Try again in a moment.', 'sui_unavailable')
  }
  return AliasesStruct.parse(o.content!).aliases.contents.map((a) => normalizeSuiAddress(a))
}

/** `signers` null: gives the address its own alias list (once). Otherwise makes `signers` the only accounts that sign for it. Pays the fee from the address. */
export async function buildKeep(n: SuiNet, address: string, signers: string[] | null, fee: { asset: 'SUI' | 'USDC'; to: string; amount: bigint }) {
  const { balance } = await n.client.getBalance({ owner: n.sponsor.toSuiAddress(), coinType: COIN.SUI.type })
  if (BigInt(balance.balance) < GAS_BUDGET) throw unavailable('Klyro cannot pay Sui gas right now. Try again later.', 'sponsor_empty')
  const tx = new Transaction()
  tx.setSender(address)
  tx.setGasOwner(n.sponsor.toSuiAddress())
  tx.setGasBudget(GAS_BUDGET)
  if (signers) tx.moveCall({ target: '0x2::address_alias::replace_all', arguments: [tx.object(suiAliasesId(address)), tx.pure.vector('address', signers)] })
  else tx.moveCall({ target: '0x2::address_alias::enable', arguments: [tx.object(SUI_ALIAS_STATE)] })
  tx.transferObjects([tx.add(coinWithBalance({ type: fee.asset === 'SUI' ? COIN.SUI.type : n.usdc, balance: fee.amount, useGasCoin: false }))], fee.to)
  // The SDK holds these calls back because an alias has full control: here it is the point, and the phone checks it is the wallet's own account.
  return tx.build({ client: n.client, restrictedMoveCalls: [] })
}
