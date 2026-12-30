/**
 * Swaps for Connect apps: any coin to any coin across the networks NEAR Intents 1Click carries. The user pays a one-time
 * deposit address from any wallet; the bridge delivers to the address the app gave, or refunds to the user's own address.
 * Klyro doesn't touch the money and adds no fee: it checks the request, opens the swap, follows it and tells the app.
 *
 * Into a Klyro account (USDC) is the exception. The bridge can't pay a contract account, so it pays Klyro, which credits the
 * account seconds later for the same fee as in the app: that is an ordinary receiving order (stellar/bridge-in.ts), followed here.
 *
 * Out of a Klyro account (from Stellar, with a Klyro account as `refundTo`) also goes through Klyro: a contract can't add the memo
 * the bridge needs. The person pays a payment request for the amount and the fee, as in the app, and Klyro pays the bridge.
 *
 * Nothing can be called back once the deposit is sent. So a cancelled or expired swap is still followed until the bridge can
 * no longer act on it, and moves on if money arrives after all.
 */
import { StrKey } from '@stellar/stellar-sdk'
import { z } from 'zod'
import { switchOf } from '../../chains/switches'
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { ApiError, bad, notFound, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { bridgeFee, bridgeOff, catalog, cleanAddress, flatFeeIn, likelySecs, oc, openOut, refresh as refreshOut, refundTo as klyroRefund } from '../stellar/bridge'
import { feeIn, quoteIn, refreshIn, sources } from '../stellar/bridge-in'
import { fromUnits, toUnits } from '../stellar/actions'
import { fmt } from '../stellar/buy'
import { findKlyroWallet } from '../stellar/klyro-payouts'
import { memoRequired } from '../stellar/memo-required'
import { stellarNet } from '../stellar/net'
import type { DevApp } from './connect'
import { toKlyroId } from './networks'
import { tellApp } from './notify'
import { pageOf, type Page } from './paging'
import { checkAddress } from './naira-settle'

type Row = Record<string, any>
type Status = 'awaiting_deposit' | 'processing' | 'incomplete' | 'completed' | 'refunded' | 'failed' | 'expired' | 'cancelled'
const FROM_BRIDGE: Record<string, Status> = { PENDING_DEPOSIT: 'awaiting_deposit', KNOWN_DEPOSIT_TX: 'processing', PROCESSING: 'processing', INCOMPLETE_DEPOSIT: 'incomplete', SUCCESS: 'completed', REFUNDED: 'refunded', FAILED: 'failed' }
const FINAL = new Set<string>(['completed', 'refunded', 'failed'])

/** How long the deposit address is good for. Bitcoin needs confirmations. */
const HOURS = (chain: string) => (chain === 'btc' ? 6 : 2)
/** The bridge can still see, and refund, a deposit this long after the deadline. */
const GRACE = '24 hours'
/** A quote that loses more of its value than this is refused: too small, or no real liquidity. */
const WORST = 0.85

export interface Coin {
  assetId: string
  chain: string
  chainName: string
  asset: string
  decimals: number
  /** The token's contract, when it is known. */
  token?: string
}

const side = { chain: z.string().trim().toLowerCase().max(20), asset: z.string().trim().toUpperCase().max(12) }
const address = z.string().max(200).transform((v) => cleanAddress(v))
export const swapField = z.object({
  from: z.object(side).strict(),
  to: z.object({ ...side, address }).strict(),
  amount: z.string().regex(/^\d{1,30}(\.\d{1,18})?$/, 'a decimal amount as text, like "25.5"'),
  refundTo: address,
  slippageBps: z.number().int().min(10).max(500).default(100),
})
export type SwapAsk = z.infer<typeof swapField>

export function assertSwapsOn(ctx: Ctx) {
  if (!ctx.cfg.CONNECT_SWAPS_ENABLED || bridgeOff(ctx)) throw new ApiError(503, 'swaps_off', 'Swaps are not available on this deployment.')
}

/** Every coin that can be swapped now. Each can be either side. */
export async function swapCoins(ctx: Ctx): Promise<Coin[]> {
  const { origin } = await catalog(ctx)
  const stellar = (['USDC', 'XLM'] as const).flatMap((asset) => (origin[asset] ? [{ assetId: origin[asset], chain: 'stellar', chainName: 'Stellar', asset, decimals: 7 }] : []))
  return [...stellar, ...(await sources(ctx)).map((s) => ({ assetId: s.assetId, chain: s.chain, chainName: s.chainName, asset: s.symbol, decimals: s.decimals, token: s.token }))]
}

async function coin(ctx: Ctx, coins: Coin[], c: { chain: string; asset: string }) {
  const hit = coins.find((x) => x.chain === c.chain && x.asset === c.asset)
  if (!hit) throw new ApiError(400, 'unsupported_asset', `${c.asset} on ${c.chain} can't be swapped right now. GET /v1/connect/swaps/assets lists what can.`)
  await assertRunning(ctx, hit)
  return hit
}

/** Refuses a network Klyro has paused. */
export async function assertRunning(ctx: Ctx, c: { chain: string; chainName: string }) {
  // Klyro's switch for a network it runs itself; a network with no switch is always on.
  if (['stellar', 'sui', 'base', 'monad', 'starknet'].includes(c.chain)) {
    const s = c.chain === 'base' || c.chain === 'monad' ? await switchOf(ctx, 'evm', c.chain) : await switchOf(ctx, c.chain, 'mainnet')
    if (!s.enabled) throw unavailable(`Klyro has paused ${c.chainName} for now. Try again later.`, 'chain_paused')
  }
}

export async function checkSide(ctx: Ctx, c: Pick<Coin, 'chain' | 'asset'> & Partial<Coin>, a: string, field: string) {
  if (c.chain !== 'stellar') return checkAddress(c.chain, a, field)
  if (StrKey.isValidContract(a)) throw new ApiError(400, 'bad_address', `${field} is a contract account (C…). Only a Klyro account can receive a swap there, as USDC. Refunds need a regular account (G…).`)
  if (!StrKey.isValidEd25519PublicKey(a)) throw new ApiError(400, 'bad_address', `${field} is not a full, valid Stellar address.`)
  const n = stellarNet(ctx)!
  // The bridge only answers "internal error" for an account that isn't there.
  const r = await ctx.fetch(`https://horizon${n.name === 'testnet' ? '-testnet' : ''}.stellar.org/accounts/${a}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (r?.status === 404) throw new ApiError(400, 'bad_address', `${field} is not an account on Stellar yet. It needs some XLM to exist.`)
  if (!r?.ok) throw unavailable('Could not check that Stellar account. Try again shortly.')
  const { balances } = (await r.json()) as { balances?: { asset_code?: string; asset_issuer?: string }[] }
  if (c.asset === 'USDC' && !balances?.some((b) => b.asset_code === 'USDC' && b.asset_issuer === n.usdcIssuer)) throw new ApiError(400, 'no_trustline', `${field} can't hold USDC yet. Its owner must add the USDC trustline first.`)
  const memo = await memoRequired(ctx, n, [a])
  if (a in memo) throw new ApiError(400, 'bad_address', `${field} belongs to ${memo[a] || 'an exchange'} and needs a memo, which the bridge can't send. Use a wallet address.`)
}

const units = (amount: string, c: Coin) => {
  const [w, f = ''] = amount.split('.')
  if (f.length > c.decimals) throw bad(`${c.asset} on ${c.chainName} has at most ${c.decimals} decimals.`)
  const v = BigInt(w + f.padEnd(c.decimals, '0'))
  if (v <= 0n) throw bad('Enter an amount above zero.')
  return v
}

interface BridgeQuote {
  quote: { amountIn: string; amountInUsd?: string; amountOut: string; amountOutUsd?: string; minAmountOut: string; depositAddress?: string; depositMemo?: string; timeEstimate?: number }
}

/** Checks the request and prices it. `open`: also asks the bridge for a deposit address. */
export async function priceSwap(ctx: Ctx, i: SwapAsk, open: boolean) {
  const coins = await swapCoins(ctx)
  const [from, to] = [await coin(ctx, coins, i.from), await coin(ctx, coins, i.to)]
  if (from.assetId === to.assetId) throw bad('Pick two different coins, or two different networks.')
  const amount = units(i.amount, from)
  // A Klyro account, by address or Klyro ID.
  const klyro = to.chain === 'stellar' && !StrKey.isValidEd25519PublicKey(i.to.address) ? await findKlyroWallet(ctx, stellarNet(ctx)!.name, i.to.address) : null
  if (klyro && to.asset !== 'USDC') throw new ApiError(400, 'unsupported_asset', 'A Klyro account receives swaps as USDC.')
  // Paid from a Klyro account: refundTo names it, by address or Klyro ID.
  const payer = from.chain === 'stellar' && !StrKey.isValidEd25519PublicKey(i.refundTo) ? await findKlyroWallet(ctx, stellarNet(ctx)!.name, i.refundTo) : null
  if (payer && to.chain === 'stellar') throw new ApiError(400, 'unsupported_asset', 'From a Klyro account, a swap goes to another network. USDC and XLM are swapped inside Klyro.')
  if (klyro && from.chain === 'stellar') throw new ApiError(400, 'unsupported_asset', 'To pay a Klyro account from Stellar, send to it directly or use /payouts/klyro.')
  await Promise.all([klyro ? null : checkSide(ctx, to, i.to.address, 'to.address'), payer ? null : checkSide(ctx, from, i.refundTo, 'refundTo')])
  const deadline = new Date(Date.now() + HOURS(from.chain) * 3600_000)
  const { quote: q } = await oc<BridgeQuote>(ctx, '/v0/quote', {
    method: 'POST',
    body: {
      dry: !open || !!klyro || !!payer,
      // Payments on Stellar share one address and are told apart by the memo.
      depositMode: from.chain === 'stellar' ? 'MEMO' : 'SIMPLE',
      swapType: 'EXACT_INPUT',
      slippageTolerance: i.slippageBps,
      originAsset: from.assetId,
      depositType: 'ORIGIN_CHAIN',
      destinationAsset: to.assetId,
      amount: amount.toString(),
      refundTo: payer ? klyroRefund(ctx, stellarNet(ctx)!) : i.refundTo,
      refundType: 'ORIGIN_CHAIN',
      recipient: klyro ? stellarNet(ctx)!.paymaster.publicKey() : i.to.address,
      recipientType: 'DESTINATION_CHAIN',
      deadline: deadline.toISOString(),
      referral: 'klyro',
    },
  }).catch((e: unknown) => {
    const m = e instanceof ApiError ? e.message : ''
    const least = /at least (\d+)/i.exec(m)?.[1]
    if (least) throw new ApiError(400, 'below_minimum', `Too small for this route. Send at least ${fmt(least, from.decimals)} ${from.asset}.`)
    if (/no liquidity/i.test(m)) throw new ApiError(422, 'no_liquidity', 'Nobody can fill a swap of that size right now. Try a smaller amount.')
    if (/trustline/i.test(m)) throw new ApiError(400, 'no_trustline', `That Stellar address can't hold ${to.chain === 'stellar' ? to.asset : from.asset} yet. Its owner must add the trustline first.`)
    if (/recipient is not valid/i.test(m)) throw new ApiError(400, 'bad_address', `to.address can't be paid on ${to.chainName}.`)
    if (/refundTo is not valid/i.test(m)) throw new ApiError(400, 'bad_address', `refundTo can't be paid on ${from.chainName}.`)
    throw e
  })
  if (q.amountIn !== amount.toString()) throw unavailable('The bridge answered for a different amount.', 'bridge_unavailable')
  const fee = klyro ? feeIn(ctx, BigInt(q.amountOut)) : 0n
  if (klyro && BigInt(q.minAmountOut) <= feeIn(ctx, BigInt(q.minAmountOut))) throw new ApiError(400, 'below_minimum', 'Too small: the fees would take all of it.')
  // From a Klyro account the fee is added on top, in the coin that pays.
  const onTop = payer ? toUnits(bridgeFee(ctx, fromUnits(amount), await flatFeeIn(ctx, from.asset as 'USDC' | 'XLM')) ?? '0') : 0n
  const [usdIn, usdOut] = [Number(q.amountInUsd ?? 0) * (1 + Number(onTop) / Number(amount)), Number(q.amountOutUsd ?? 0) - Number(fmt(fee.toString(), 7))]
  if (usdIn > 0 && usdOut < usdIn * WORST) throw new ApiError(422, 'poor_price', `This swap would lose about ${Math.round((1 - usdOut / usdIn) * 100)}% of its value. Try a larger amount, or another coin.`)
  const net = (v: string) => fmt((BigInt(v) - (klyro ? feeIn(ctx, BigInt(v)) : 0n)).toString(), to.decimals)
  return { from, to, address: klyro?.address ?? i.to.address, klyro: !!klyro, payer, pay: payer ? { asset: from.asset as 'USDC' | 'XLM', amount: fromUnits(amount + onTop), fee: fromUnits(onTop) } : null, deadline, usdIn, usdOut, fee: fmt(fee.toString(), 7), expected: net(q.amountOut), min: net(q.minAmountOut), q }
}

export async function quoteSwap(ctx: Ctx, asked: SwapAsk) {
  const i = await toKlyroId(ctx, asked, () => swapCoins(ctx))
  const { from, to, address, q, usdIn, usdOut, fee, expected, min, pay } = await priceSwap(ctx, i, false)
  return {
    from: { chain: from.chain, asset: from.asset, amount: fmt(q.amountIn, from.decimals), usd: usdIn || null },
    to: { chain: to.chain, asset: to.asset, address, expectedAmount: expected, minAmount: min, usd: usdOut || null },
    /** Already taken off the amounts above. */
    klyroFeeUsdc: fee,
    /** Out of a Klyro account: what the person approves. `fee` is Klyro's part of it, on top of `from.amount`. */
    pay,
    timeEstimateSecs: q.timeEstimate ?? null,
    /** What to tell the user: the bridge's estimate leaves out waiting for the payment and paying out. */
    likelySecs: likelySecs(q.timeEstimate, from.chain, to.chain),
  }
}

export function publicSwap(o: Row) {
  return {
    id: o.id as string,
    customerRef: (o.customer_ref as string | null) ?? null,
    status: o.status as Status,
    from: { chain: o.from_chain as string, asset: o.from_symbol as string, amount: o.amount_in as string },
    to: { chain: o.to_chain as string, asset: o.to_symbol as string, address: o.recipient as string, expectedAmount: o.expected_out as string, minAmount: o.min_out as string, amount: (o.amount_out as string | null) ?? null },
    /** Out of a Klyro account: the payment request the person approves. `fee` is Klyro's part of `amount`. */
    pay: o.pay_request_id ? { requestId: o.pay_request_id as string, asset: o.from_symbol as string, amount: o.pay_amount as string, fee: o.pay_fee as string } : null,
    /** Pay exactly `amount` here, with the memo when there is one. Null when `pay` is set. */
    deposit: o.pay_request_id ? null : { address: o.deposit_address as string, memo: (o.deposit_memo as string | null) ?? null, amount: o.amount_in as string },
    refundTo: o.refund_to as string,
    depositTx: (o.deposit_tx as string | null) ?? null,
    deliveredTx: (o.delivered_tx as string | null) ?? null,
    refundTx: (o.refund_tx as string | null) ?? null,
    error: (o.error as string | null) ?? null,
    metadata: o.metadata ?? null,
    expiresAt: new Date(o.deadline).toISOString(),
    createdAt: new Date(o.created_at).toISOString(),
  }
}

export async function openSwap(ctx: Ctx, app: DevApp, asked: SwapAsk & { idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }) {
  const prior = async () => (await ctx.db.query('select * from app_swaps where app_id = $1 and idempotency_key = $2', [app.id, asked.idempotencyKey])).rows[0] as Row | undefined
  const before = await prior()
  if (before) return { swap: publicSwap(before), replayed: true }
  const i = await toKlyroId(ctx, asked, () => swapCoins(ctx))
  const p = await priceSwap(ctx, i, true)
  const { from, to, usdIn } = p
  let { q, deadline } = p
  let bridgeIn: string | null = null
  let out: Awaited<ReturnType<typeof openOut>> | null = null
  if (p.klyro) {
    const { order } = await quoteIn(ctx, p.address, { sourceAsset: from.assetId, amount: fmt(q.amountIn, from.decimals), refundTo: i.refundTo, slippageBps: i.slippageBps }, true)
    bridgeIn = order.id
    q = { ...q, depositAddress: order.deposit.address, depositMemo: order.deposit.memo ?? undefined }
    deadline = new Date(order.deadline)
  }
  if (p.payer) {
    out = await openOut(ctx, stellarNet(ctx)!, { address: p.payer.address, asset: from.asset as 'USDC' | 'XLM', amount: fmt(q.amountIn, from.decimals), dest: { assetId: to.assetId, chain: to.chain, symbol: to.asset, decimals: to.decimals }, recipient: i.to.address, slippageBps: i.slippageBps, appId: app.id })
    // Never shown: a Klyro account can't pay it. The price is the opened order's.
    q = { ...q, depositAddress: `klyro:${out.requestId}`, depositMemo: undefined }
    ;[p.expected, p.min] = [fmt(out.row.amount_out, to.decimals), fmt(out.row.min_amount_out, to.decimals)]
    deadline = new Date(out.row.deadline)
  }
  // A Stellar deposit with no memo could not be told from anyone else's.
  if (!q.depositAddress || (from.chain === 'stellar' && !out && !q.depositMemo)) throw unavailable('The bridge gave no deposit address. Try again shortly.', 'bridge_unavailable')
  const { rows } = await ctx.db.query(
    `insert into app_swaps (id, app_id, customer_ref, idempotency_key, metadata, from_chain, from_symbol, from_decimals, amount_in, to_chain, to_symbol, to_decimals, recipient, refund_to, expected_out, min_out, usd_in, deposit_address, deposit_memo, deadline, bridge_in_id, bridge_out_id, pay_request_id, pay_amount, pay_fee)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) on conflict (app_id, idempotency_key) do nothing returning *`,
    [`swp_${randomToken(12)}`, app.id, i.customerRef ?? null, i.idempotencyKey, i.metadata ? JSON.stringify(i.metadata) : null, from.chain, from.asset, from.decimals, fmt(q.amountIn, from.decimals), to.chain, to.asset, to.decimals, p.address, p.payer?.address ?? i.refundTo, p.expected, p.min, usdIn || null, q.depositAddress, q.depositMemo ?? null, deadline, bridgeIn, out?.row.id ?? null, out?.requestId ?? null, out?.total ?? null, out ? (out.fee ?? '0') : null],
  )
  // The same key twice at once: the first one stands, and this deposit address is never shown.
  return rows[0] ? { swap: publicSwap(rows[0]), replayed: false } : { swap: publicSwap((await prior())!), replayed: true }
}

const mine = async (ctx: Ctx, app: DevApp, id: string) => {
  const o = (await ctx.db.query('select * from app_swaps where id = $1 and app_id = $2', [id, app.id])).rows[0] as Row | undefined
  if (!o) throw notFound('No such swap for this app.')
  return o
}

/** Moves a swap on and tells the app, together, once. Nothing happens if another process moved it first. */
async function move(ctx: Ctx, o: Row, to: Status, set: { depositTx?: string | null; deliveredTx?: string | null; refundTx?: string | null; amountOut?: string | null; error?: string | null } = {}): Promise<Row> {
  return tx(ctx.db, async (c) => {
    const { rows } = await c.query(
      `update app_swaps set status = $3, deposit_tx = coalesce($4, deposit_tx), delivered_tx = coalesce($5, delivered_tx), refund_tx = coalesce($6, refund_tx), amount_out = coalesce($7, amount_out), error = $8, updated_at = now()
        where id = $1 and status = $2 returning *`,
      [o.id, o.status, to, set.depositTx ?? null, set.deliveredTx ?? null, set.refundTx ?? null, set.amountOut ?? null, set.error ?? null],
    )
    if (!rows[0]) return (await c.query('select * from app_swaps where id = $1', [o.id])).rows[0]
    if (to !== o.status && to !== 'awaiting_deposit') await tellApp(ctx, c, o.app_id, `swap.${to}`, publicSwap(rows[0]))
    return rows[0]
  })
}

export interface BridgeStatus {
  status: string
  swapDetails?: { amountOutFormatted?: string; originChainTxHashes?: { hash: string }[]; destinationChainTxHashes?: { hash: string }[]; refundReason?: string }
}

/** A receiving order's status, as the app sees it. Money that has arrived but isn't credited yet is still `processing`. */
const FROM_ORDER: Record<string, Status> = { awaiting_deposit: 'awaiting_deposit', deposited: 'processing', processing: 'processing', incomplete: 'incomplete', received: 'processing', requires_attention: 'processing', credited: 'completed', refunded: 'refunded', failed: 'failed', expired: 'expired' }

/** Into a Klyro account: the receiving order's own worker moves it, and the swap follows. `ask`: look at the bridge now. */
async function followOrder(ctx: Ctx, o: Row, ask: boolean): Promise<Row> {
  let b = (await ctx.db.query('select * from bridge_in_orders where id = $1', [o.bridge_in_id])).rows[0] as Row
  if (ask) b = await refreshIn(ctx, b)
  let next = FROM_ORDER[b.status] ?? (o.status as Status)
  if (next === 'awaiting_deposit' && o.status !== 'awaiting_deposit') return o
  if (next === 'awaiting_deposit' && new Date(o.deadline) < new Date()) next = 'expired'
  if (next === o.status || (next === 'expired' && o.status === 'cancelled')) return o
  const credited = next === 'completed' ? fmt((BigInt(b.received_units) - BigInt(b.fee_units)).toString(), 7) : null
  return move(ctx, o, next, { depositTx: b.origin_tx, deliveredTx: next === 'completed' ? b.credit_tx : null, amountOut: credited, error: next === 'expired' ? 'Nothing was paid in time.' : next === 'completed' || next === 'processing' ? null : b.error })
}

/** An order from a Klyro account, as the app sees it. */
const FROM_OUT: Record<string, Status> = { awaiting_deposit: 'awaiting_deposit', deposited: 'processing', processing: 'processing', incomplete: 'processing', refunding: 'processing', success: 'completed', refunded: 'refunded', failed: 'failed', expired: 'expired' }

/** Out of a Klyro account: the order's own worker moves it, and the swap follows. `ask`: look at the bridge now. */
async function followOut(ctx: Ctx, o: Row, ask: boolean): Promise<Row> {
  const read = async () => (await ctx.db.query('select b.*, r.paid_tx from bridge_orders b join payment_requests r on r.id = b.request_id where b.id = $1', [o.bridge_out_id])).rows[0] as Row
  let b = await read()
  if (ask) {
    await refreshOut(ctx, b)
    b = await read()
  }
  let next = FROM_OUT[b.status] ?? (o.status as Status)
  // Paid, and Klyro is paying the bridge now; or done, but the bridge has not named the delivery yet.
  if ((next === 'awaiting_deposit' && b.deposit_tx) || (next === 'completed' && !b.dest_tx)) next = 'processing'
  if (next === 'awaiting_deposit' && o.status !== 'awaiting_deposit') return o
  if (next === o.status || (next === 'expired' && o.status === 'cancelled')) return o
  const got = next === 'completed' ? await bridgeStatusOf(ctx, b.deposit_address, b.deposit_memo).then((s) => s.swapDetails?.amountOutFormatted ?? null, () => null) : null
  const error =
    next === 'expired' ? 'Nothing was paid in time.' : next === 'refunded' ? `The swap could not finish. The ${o.from_symbol} went back to the Klyro account that paid.` : next === 'failed' ? 'The bridge could not finish or refund this swap. Contact Klyro support with its id.' : null
  return move(ctx, o, next, { depositTx: b.paid_tx, deliveredTx: b.dest_tx, refundTx: next === 'refunded' ? b.refund_tx : null, amountOut: got, error })
}

const bridgeStatusOf = (ctx: Ctx, address: string, memo: string | null) => oc<BridgeStatus>(ctx, `/v0/status?depositAddress=${encodeURIComponent(address)}${memo ? `&depositMemo=${encodeURIComponent(memo)}` : ''}`)

/** Reads the bridge's view of a swap and moves it on. */
export async function refreshSwap(ctx: Ctx, o: Row, ask = false): Promise<Row> {
  if (FINAL.has(o.status)) return o
  if (o.bridge_in_id) return followOrder(ctx, o, ask)
  if (o.bridge_out_id) return followOut(ctx, o, ask)
  const s = await bridgeStatusOf(ctx, o.deposit_address, o.deposit_memo)
  const d = s.swapDetails
  const [depositTx, outTx] = [d?.originChainTxHashes?.[0]?.hash ?? null, d?.destinationChainTxHashes?.[0]?.hash ?? null]
  let next = FROM_BRIDGE[s.status] ?? (o.status as Status)
  // The bridge names the delivery shortly after it says it succeeded: not done until it does.
  if (next === 'completed' && !outTx) next = 'processing'
  // It can briefly say "pending" after it has seen the deposit: never move back.
  if (next === 'awaiting_deposit' && o.status !== 'awaiting_deposit') return o
  if (next === 'awaiting_deposit' && new Date(o.deadline) < new Date()) next = 'expired'
  if (next === o.status) return o
  if (next === 'completed') return move(ctx, o, next, { depositTx, deliveredTx: outTx, amountOut: d?.amountOutFormatted })
  if (next === 'refunded') return move(ctx, o, next, { depositTx, refundTx: outTx, error: `The swap could not finish. The ${o.from_symbol} went back to refundTo, less the network's fee${d?.refundReason ? ` (${d.refundReason})` : ''}.` })
  if (next === 'incomplete') return move(ctx, o, next, { depositTx, error: `Less than ${o.amount_in} ${o.from_symbol} arrived. Send the rest to the same address before expiresAt, or it is refunded.` })
  if (next === 'failed') return move(ctx, o, next, { depositTx, error: 'The bridge could not finish or refund this swap. Contact Klyro support with its id.' })
  return move(ctx, o, next, { depositTx, error: next === 'expired' ? 'Nothing was paid in time.' : null })
}

export async function getSwap(ctx: Ctx, app: DevApp, id: string) {
  const o = await mine(ctx, app, id)
  return publicSwap(await refreshSwap(ctx, o).catch(() => o))
}

export async function listSwaps(ctx: Ctx, app: DevApp, q: Page) {
  const { rows, before } = await pageOf(ctx, 'app_swaps', app.id, q)
  return { items: rows.map(publicSwap), before }
}

/** Tells the bridge which transaction paid, so it need not look for it. Optional: it watches the network too. */
export async function depositSent(ctx: Ctx, app: DevApp, id: string, txHash: string) {
  const o = await mine(ctx, app, id)
  // From a Klyro account Klyro pays the bridge itself, so there is nothing to name.
  if (FINAL.has(o.status) || o.bridge_out_id) return publicSwap(o)
  await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash, depositAddress: o.deposit_address, ...(o.deposit_memo ? { memo: o.deposit_memo } : {}) } })
  return publicSwap(await refreshSwap(ctx, o).catch(() => o))
}

/** Stops waiting for an unpaid swap. The bridge can't be told, so it is asked first whether money is already on its way. */
export async function cancelSwap(ctx: Ctx, app: DevApp, id: string) {
  let o = await mine(ctx, app, id)
  if (o.status === 'cancelled') return publicSwap(o)
  if (o.bridge_out_id && o.status === 'awaiting_deposit') {
    // The request and the order close together, so it can't be paid any more.
    const { rowCount } = await ctx.db.query(
      `with r as (
         update payment_requests p set status = 'cancelled' from bridge_orders b
          where b.id = $1 and b.status = 'awaiting_deposit' and b.deposit_tx is null and p.id = b.request_id and p.status in ('open', 'expired') returning p.id)
       update bridge_orders b set status = 'expired', updated_at = now() from r where b.request_id = r.id and b.status = 'awaiting_deposit'`,
      [o.bridge_out_id],
    )
    if (!rowCount) throw new ApiError(409, 'not_cancellable', 'This swap is being paid or has been paid, so it cannot be cancelled.')
    return publicSwap(await move(ctx, o, 'cancelled', { error: 'Cancelled. It can no longer be paid.' }))
  }
  o = await refreshSwap(ctx, o, true)
  if (o.status !== 'awaiting_deposit' && o.status !== 'expired') throw new ApiError(409, 'not_cancellable', 'This swap has already been paid, so it cannot be cancelled.')
  return publicSwap(await move(ctx, o, 'cancelled', { error: 'Cancelled. Do not pay the deposit address: a payment sent there still goes through.' }))
}

/** Follows open swaps (worker): paid ones first, then unpaid, and now and then the closed ones a late payment could still reach. */
export async function swapsTick(ctx: Ctx) {
  if (bridgeOff(ctx)) return 0
  const { rows } = await ctx.db.query(
    `update app_swaps set checked_at = now() where id in (
       select id from app_swaps
        where status in ('awaiting_deposit', 'processing', 'incomplete') or (status in ('expired', 'cancelled') and deadline > now() - $1::interval and checked_at < now() - interval '10 minutes')
        order by status in ('expired', 'cancelled'), status = 'awaiting_deposit', checked_at limit 25) returning *`,
    [GRACE],
  )
  await Promise.all(rows.map((o) => refreshSwap(ctx, o).catch((e) => ctx.log.warn({ swap: o.id, err: (e as Error).message }, 'swap check failed; will retry'))))
  return rows.length
}
