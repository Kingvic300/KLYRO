/**
 * SUI ⇄ USDC on DeepBook v3, gas paid by Klyro's sponsor. One transaction: take the input from the
 * sender, send Klyro's fee off it, swap the rest on the SUI/USDC pool (DeepBook takes its taker fee
 * from the input, so no DEEP is needed), and return everything to the sender. The pool skips its own
 * `minOut` check when the amount is too small to trade, and "succeeds" with nothing swapped. So the
 * transaction also splits `minOut` off what was bought: with less than that there, all of it fails.
 * verify-sui on the device checks this exact shape before the passkey signs.
 */
import { DeepBookClient, mainnetCoins, mainnetPackageIds, mainnetPools } from '@mysten/deepbook-v3'
import { Transaction, coinWithBalance } from '@mysten/sui/transactions'
import { bad, unavailable } from '../exception/errors'
import { COIN, type SuiNet } from './sui'

const GAS_BUDGET = 50_000_000n
const POOL = mainnetPools.SUI_USDC
const PACKAGE = mainnetPackageIds.DEEPBOOK_PACKAGE_ID

export type SuiSwapAsset = 'SUI' | 'USDC'

function mainnet(n: SuiNet) {
  if (n.name !== 'mainnet') throw unavailable('Sui swaps are only on mainnet.', 'not_configured')
}

/** What the pool gives for `units` of the input (Klyro's fee already taken off). */
export async function quoteSuiSwap(n: SuiNet, from: SuiSwapAsset, units: bigint) {
  mainnet(n)
  const db = new DeepBookClient({ client: n.client, address: n.sponsor.toSuiAddress(), network: 'mainnet' })
  const amount = Number(units) / (from === 'SUI' ? 1e9 : 1e6)
  const q = from === 'SUI' ? await db.getQuoteQuantityOutInputFee('SUI_USDC', amount) : await db.getBaseQuantityOutInputFee('SUI_USDC', amount)
  return BigInt(Math.floor((from === 'SUI' ? q.quoteOut * 1e6 : q.baseOut * 1e9) + 1e-3))
}

export async function buildSuiSwap(n: SuiNet, sender: string, s: { from: SuiSwapAsset; amount: bigint; fee: bigint; feeTo: string; minOut: bigint; guard: boolean }) {
  mainnet(n)
  const type = s.from === 'SUI' ? COIN.SUI.type : n.usdc
  const [mine, sponsor] = await Promise.all([n.client.getBalance({ owner: sender, coinType: type }), n.client.getBalance({ owner: n.sponsor.toSuiAddress(), coinType: COIN.SUI.type })])
  if (BigInt(mine.balance.balance) < s.amount) throw bad(`Not enough ${s.from} in this account.`, 'balance')
  if (BigInt(sponsor.balance.balance) < GAS_BUDGET) throw unavailable('Klyro cannot pay Sui gas right now. Try again later.', 'sponsor_empty')
  const tx = new Transaction()
  tx.setSender(sender)
  tx.setGasOwner(n.sponsor.toSuiAddress())
  tx.setGasBudget(GAS_BUDGET)
  // useGasCoin: false, so the sender's SUI never comes from the sponsor's gas coin.
  const coin = tx.add(coinWithBalance({ type, balance: s.amount, useGasCoin: false }))
  if (s.fee > 0n) {
    const [paid] = tx.splitCoins(coin, [s.fee])
    tx.transferObjects([paid], s.feeTo)
  }
  const deepType = mainnetCoins.DEEP.type
  const deep = tx.moveCall({ target: '0x2::coin::zero', typeArguments: [deepType] })
  const [base, quote, deepBack] = tx.moveCall({
    target: `${PACKAGE}::pool::${s.from === 'SUI' ? 'swap_exact_base_for_quote' : 'swap_exact_quote_for_base'}`,
    typeArguments: [COIN.SUI.type, n.usdc],
    arguments: [tx.object(POOL.address), coin, deep, tx.pure.u64(s.minOut), tx.object.clock()],
  })
  if (s.guard) {
    const bought = s.from === 'SUI' ? quote : base
    const [least] = tx.splitCoins(bought, [s.minOut])
    tx.mergeCoins(bought, [least])
  }
  tx.transferObjects([base, quote, deepBack], sender)
  return tx.build({ client: n.client })
}
