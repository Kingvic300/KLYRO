/**
 * USDC between chains by NEAR Intents, for the pairs Circle can't carry: BNB Chain either way, and into Aptos. The
 * sender pays a one-time deposit address with an ordinary transfer; NEAR Intents delivers it, or returns it to the sender. Klyro
 * doesn't touch the money, adds no fee and keeps no record. The pricing and address checks are the swap API's (connect/swaps.ts).
 */
import type { BridgeQuote, BridgeStatus, BridgeTransfer } from '@klyro/sdk/bridge'
import type { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad } from '../../exception/errors'
import { assertSwapsOn, priceSwap, swapCoins, type BridgeStatus as NearStatus } from '../connect/swaps'
import { bridgeOff, oc } from '../stellar/bridge'
import { fmt } from '../stellar/buy'
import type { Ask, transferField } from './bridge'

/** NEAR Intents' own names for the chains it shares with Circle, and for its own. */
const CODE: Record<string, string> = { ethereum: 'eth', arbitrum: 'arb', polygon: 'pol', optimism: 'op', avalanche: 'avax', solana: 'sol', base: 'base', monad: 'monad', stellar: 'stellar', sui: 'sui', aptos: 'aptos', bnb: 'bsc' }
export const NEAR_ONLY = ['bnb']

/** The chains (by the bridge's names) NEAR Intents moves USDC on now. Empty when swaps are off. */
export async function onNear(ctx: Ctx): Promise<Set<string>> {
  if (!ctx.cfg.CONNECT_SWAPS_ENABLED || bridgeOff(ctx)) return new Set()
  const live = new Set((await swapCoins(ctx)).filter((c) => c.asset === 'USDC').map((c) => c.chain))
  return new Set(Object.keys(CODE).filter((id) => live.has(CODE[id])))
}

async function price(ctx: Ctx, i: Ask, open: boolean) {
  assertSwapsOn(ctx)
  if (!i.sender || !i.recipient) throw bad('This route is priced for its addresses: send both `sender` and `recipient`.')
  const p = await priceSwap(ctx, { from: { chain: CODE[i.from], asset: 'USDC' }, to: { chain: CODE[i.to], asset: 'USDC', address: i.recipient }, amount: i.amount, refundTo: i.sender, slippageBps: 100 }, open)
  if (p.klyro) throw new ApiError(400, 'bad_address', 'A Klyro account takes this route from inside the Klyro app only. Give a regular Stellar account (G…).')
  const paid = fmt(p.q.amountIn, p.from.decimals)
  // Both sides are USDC, so what is missing is the price. Compared at 6 decimals.
  const at6 = (v: string, d: number) => (d >= 6 ? BigInt(v) / 10n ** BigInt(d - 6) : BigInt(v) * 10n ** BigInt(6 - d))
  const cost = at6(p.q.amountIn, p.from.decimals) - at6(p.q.amountOut, p.to.decimals)
  const total = cost > 0n ? cost : 0n
  const secs = p.q.timeEstimate ?? 60
  const quote: BridgeQuote = {
    from: i.from,
    to: i.to,
    amount: paid,
    speed: 'standard',
    fees: { delivery: fmt(total.toString(), 6), speed: '0', klyro: '0', total: fmt(total.toString(), 6) },
    recipientGets: p.expected,
    leastRecipientGets: p.min,
    via: 'near',
    delivery: 'automatic',
    usualTime: secs < 60 ? 'one to three minutes' : `about ${Math.ceil(secs / 60) + 1} minutes`,
    opensAccount: false,
  }
  return { ...p, quote, total }
}

export const nearQuote = async (ctx: Ctx, i: Ask) => (await price(ctx, i, false)).quote

export async function nearPrepare(ctx: Ctx, i: z.infer<typeof transferField>): Promise<BridgeTransfer> {
  const { q, quote, deadline, from, to, total } = await price(ctx, i, true)
  if (i.maxFee) {
    const [w, f = ''] = i.maxFee.split('.')
    if (total > BigInt(w + f.padEnd(6, '0'))) throw new ApiError(409, 'fee_above_limit', `Fees are now ${quote.fees.total} USDC, above your limit of ${i.maxFee}. Show the new price and ask again.`)
  }
  // On Stellar every deposit shares one address: without the memo it could not be told from anyone else's.
  if (!q.depositAddress || (i.from === 'stellar' && !q.depositMemo)) throw new ApiError(503, 'route_unavailable', 'NEAR Intents gave no deposit address. Try again shortly.')
  const memo = q.depositMemo ?? null
  return {
    quote,
    sender: i.sender,
    recipient: i.recipient,
    again: false,
    follow: { from: 'near', id: memo ? `${q.depositAddress}:${memo}` : q.depositAddress },
    steps: [
      {
        id: 'deposit',
        description: `Send exactly ${quote.amount} USDC on ${from.chainName} to the deposit address${memo ? ', with the memo' : ''}. About ${quote.recipientGets} USDC arrives on ${to.chainName}. If it can't be delivered, it returns to the sender.`,
        tx: { kind: 'deposit', chain: i.from, token: 'USDC', address: q.depositAddress, memo, amount: quote.amount, expiresAt: deadline.toISOString() },
      },
    ],
  }
}

/** `id` is the deposit address, with `:memo` after it on Stellar. */
export async function nearStatus(ctx: Ctx, id: string): Promise<BridgeStatus> {
  if (!/^[\w.-]{10,130}(:[\w-]{1,64})?$/.test(id)) throw bad('That is not the id of a transfer.')
  const [address, memo] = id.split(':')
  const s = await oc<NearStatus>(ctx, `/v0/status?depositAddress=${encodeURIComponent(address)}${memo ? `&depositMemo=${encodeURIComponent(memo)}` : ''}`)
  const tx = s.swapDetails?.destinationChainTxHashes?.[0]?.hash ?? null
  const base = { from: 'near', to: null, amount: null, deliveryTx: null, reason: null }
  switch (s.status) {
    case 'SUCCESS':
      // It names the delivery shortly after it says it succeeded.
      return tx ? { ...base, state: 'delivered', amount: s.swapDetails?.amountOutFormatted ?? null, deliveryTx: tx } : { ...base, state: 'delivering' }
    case 'REFUNDED':
      return { ...base, state: 'refunded', deliveryTx: tx, reason: s.swapDetails?.refundReason ?? null }
    case 'FAILED':
      return { ...base, state: 'failed', reason: 'NEAR Intents could not finish or refund it. Contact Klyro support with this id.' }
    case 'INCOMPLETE_DEPOSIT':
      return { ...base, state: 'waiting', reason: 'Less than the full amount arrived. Send the rest to the same address before it expires, or it is refunded.' }
    case 'KNOWN_DEPOSIT_TX':
    case 'PROCESSING':
      return { ...base, state: 'delivering' }
    default:
      return { ...base, state: 'waiting' }
  }
}
