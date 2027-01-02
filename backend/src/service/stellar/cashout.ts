/**
 * Cashing out USDC from a Klyro account on Stellar to a Nigerian bank account, through Linq
 * for Business (B2B offramp, https://switch.uselinq.xyz/llms-full.txt).
 *
 *   1. POST /accounts/:address/cashout: Klyro checks the bank account and prices the naira at
 *      Linq's rate. No Linq order yet: Linq hears of a cash-out only once the user has paid.
 *   2. The user pays Klyro the amount and fee (a payment request): review, passkey, Klyro's rules.
 *   3. Paid: Klyro opens the Linq order and sends Linq's USDC to its deposit account at once
 *      (fundCashout); any failure there pays the user back in full. Connect apps' payouts still
 *      open the Linq order first (openPayout) and deposit to Klyro's deposit account.
 *   4. The worker (and Linq's signed webhook at POST /v1/webhooks/linq) follow the order. Linq refunds a failed payout to a
 *      G account (a contract account can't receive it there): Klyro's paymaster, which already
 *      holds a USDC trustline. Klyro then pays the user back once.
 *
 * Linq is mainnet only and every order moves real money. Off unless LINQ_ENABLED=1, LINQ_API_KEY
 * is set and Stellar runs on mainnet. The browser never talks to Linq.
 */
import { neverPaid, track } from './payouts'
import { tx } from '../../data/db'
import { shown } from '../../gateway/market'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { paymasterTransfer } from './core'
import { refundToWallet } from './deposits'
import { fromUnits, toUnits } from './actions'
import { stellarNet, tokens, type StellarDeployment } from './net'
import { event } from './events'
import { tellApp } from '../connect/notify'
import { accountKey, screenPayout } from '../aml/screen'

type Status = 'awaiting_deposit' | 'deposited' | 'processing' | 'success' | 'refund_due' | 'refunding' | 'refunded' | 'failed' | 'expired'
const FINAL = new Set<Status>(['success', 'refunded', 'failed', 'expired'])
export const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const

/** Null when cash-out is available, else why not. */
export function cashoutOff(ctx: Ctx): string | null {
  const n = stellarNet(ctx)
  if (!n) return 'Stellar is not enabled on this deployment.'
  if (!ctx.cfg.LINQ_ENABLED || !ctx.cfg.LINQ_API_KEY) return 'Cash-out to a bank is not enabled on this deployment.'
  // Linq has no sandbox. Another LINQ_API_URL (a test double) may serve testnet.
  if (n.name !== 'mainnet' && ctx.cfg.LINQ_API_URL === DEFAULT_LINQ) return 'Cash-out runs on Stellar mainnet only: Linq has no test network.'
  return null
}
export const DEFAULT_LINQ = 'https://confidential-brianna-uselinq-52e2b233.koyeb.app'

/** Waits between attempts while Linq's host wakes from idle (it answers 502-504 or not at all). */
const RETRY_MS = [2_000, 5_000, 10_000]

export async function linq<T>(ctx: Ctx, path: string, init?: { method?: string; body?: unknown; auth?: boolean }): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
  if (init?.auth !== false) headers['x-api-key'] = ctx.cfg.LINQ_API_KEY ?? ''
  // Safe to repeat: reads, and order creation, which carries the same idempotencyKey every time.
  const tries = (init?.method ?? 'GET') === 'GET' || path === '/b2b/offramp' || path === '/b2b/verifybank' || path === '/b2b/customers' ? RETRY_MS.length + 1 : 1
  let r: Response | null = null
  for (let i = 0; i < tries; i++) {
    if (i > 0) await new Promise((x) => setTimeout(x, RETRY_MS[i - 1]))
    r = await ctx
      .fetch(`${ctx.cfg.LINQ_API_URL.replace(/\/$/, '')}${path}`, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(30_000),
      })
      .catch(() => null)
    if (r && ![502, 503, 504].includes(r.status)) break
  }
  if (!r) throw unavailable('The naira payment provider is not answering. Try again shortly.', 'cashout_unavailable')
  const j = (await r.json().catch(() => null)) as (T & { message?: string }) | null
  if (!r.ok || j === null) {
    const msg = typeof j?.message === 'string' ? j.message.split('\n')[0].slice(0, 200) : `HTTP ${r.status}`
    if (r.status === 401 || r.status === 403) ctx.log.error({ status: r.status }, 'Linq refused the API key')
    throw new ApiError(r.status >= 500 || r.status === 401 || r.status === 403 || j === null ? 503 : r.status === 429 ? 429 : 422, 'cashout_refused', `The naira payment provider refused this: ${msg}`)
  }
  return j
}

/** A Linq number (naira or USDC) as a decimal string, rounded to `dp` places. */
export const dec = (n: unknown, dp: number) => {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw unavailable('The naira payment provider gave an unusable amount.', 'cashout_unavailable')
  return n.toFixed(dp).replace(/\.?0+$/, '')
}

let banksCache: { at: number; list: { name: string; code: string }[] } | null = null
export async function banks(ctx: Ctx) {
  if (banksCache && Date.now() - banksCache.at < 24 * 3600_000) return banksCache.list
  let list: { name: string; code: string }[] = []
  try {
    const r = await ctx.fetch(ctx.cfg.LINQ_BANKS_URL, { signal: AbortSignal.timeout(20_000) })
    const j = (await r.json()) as { data?: { name?: unknown; bank_code?: unknown }[] }
    list = (j.data ?? []).filter((b) => typeof b.name === 'string' && typeof b.bank_code === 'string' && /^\d{3,6}$/.test(b.bank_code)).map((b) => ({ name: b.name as string, code: b.bank_code as string }))
  } catch {
    /* fall through */
  }
  if (!list.length) throw unavailable('The bank list is not available right now.', 'cashout_unavailable')
  list.sort((a, b) => a.name.localeCompare(b.name))
  banksCache = { at: Date.now(), list }
  return list
}

/** `converting`: the coin was seen and is being swapped, or the bank payout is about to open. */
export const shownStatus = (o: Record<string, any>) => (o.status === 'awaiting_deposit' && o.converting_at ? 'converting' : o.status) as Status | 'converting'

export function publicOrder(o: Record<string, any>) {
  return {
    id: o.id,
    amountNgn: o.amount_ngn,
    amountUsdc: o.amount_usdc,
    rate: o.rate,
    bank: { name: o.bank_name, code: o.bank_code, accountLast4: o.account_last4, accountName: o.account_name },
    // Users and apps pay Klyro, never Linq directly: Klyro forwards the deposit and keeps its fee.
    klyroFeeUsdc: o.fee_usdc ?? null,
    status: shownStatus(o),
    depositTx: o.deposit_tx,
    paidNgn: o.paid_ngn,
    refund: o.refund_amount ? { amount: o.refund_amount, tx: o.refund_tx } : null,
    error: o.error,
    deadline: o.deadline,
    createdAt: o.created_at,
    /** Paid with another coin (cashout-any.ts). Until it has been swapped, the amounts above are estimates. */
    from: o.from_chain ? { chain: o.from_chain as string, asset: o.from_asset as string, amount: o.from_amount as string, refundTo: o.from_refund_to as string } : null,
  }
}

/** Linq's status string → order status. Linq's states are free text; anything unknown leaves the order as it is. */
export function next(o: { status: Status; deposit_tx: string | null }, linqStatus: string): Status | null {
  const s = linqStatus.trim().toLowerCase()
  // Funds are at Linq only once Klyro sent them (a real deposit hash, not the 'sending' claim).
  // Linq says "processing: wallet worker on it.." from the moment an order opens, while it waits
  // for the deposit: before Klyro has paid, that is not a payout, and the order stays waiting.
  const funded = (!!o.deposit_tx && o.deposit_tx !== 'sending') || o.status === 'deposited' || o.status === 'processing'
  if (s === 'disbursed' || s === 'settled in treasury') return 'success'
  if (!funded) return s.startsWith('timeout') || s === 'failed' ? 'expired' : null
  if (s.startsWith('processing')) return 'processing'
  // Funded and then failed or timed out: watch for Linq's refund. The worker gives up after a day.
  if (s.startsWith('timeout') || s === 'failed') return 'refund_due'
  return null
}

/** Reads Linq's view of an order and moves it on; pays back a refunded cash-out. Returns the row. */
export async function refresh(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  const before = o.status
  const after = await advance(ctx, o)
  if (after.app_id && after.status !== before) await notifyApp(ctx, after).catch((e) => ctx.log.warn({ order: after.id, err: (e as Error).message }, 'app webhook enqueue failed'))
  if (after.status !== before) await notifyVia(ctx, after)
  return after
}

/** A user's cash-out opened from an app's cashOut(), as that app may see it: no account name or number. */
export function viaAppCashout(o: Record<string, any>) {
  return { id: o.id as string, status: o.status as Status, amountNgn: o.amount_ngn, amountUsdc: o.amount_usdc, bank: { name: o.bank_name, accountLast4: o.account_last4 }, paidNgn: o.paid_ngn ?? null, refunded: !!o.refund_tx, error: o.error ?? null, createdAt: o.created_at, updatedAt: o.updated_at }
}

/** Tells the app that opened this user's cash-out (cashOut()) about its new status: cashout.<status>. */
export async function notifyVia(ctx: Ctx, o: Record<string, any>) {
  if (!o?.via_app_id) return
  try {
    await tellApp(ctx, ctx.db, o.via_app_id, `cashout.${o.status}`, viaAppCashout(o))
  } catch (e) {
    ctx.log.warn({ order: o.id, err: (e as Error).message }, 'cashout webhook enqueue failed')
  }
}

/** Tells a Connect app its payout changed (signed webhook, retried by the webhook worker). */
async function notifyApp(ctx: Ctx, o: Record<string, any>) {
  await tellApp(ctx, ctx.db, o.app_id, `naira.payout.${shownStatus(o)}`, appPayout(o))
}

/** Tells whichever app a cash-out belongs to. Never throws. */
export async function tellOrder(ctx: Ctx, o: Record<string, any>) {
  if (o?.app_id) return notifyApp(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'app webhook enqueue failed'))
  return notifyVia(ctx, o)
}

/** A payout as a Connect app sees it. */
export function appPayout(o: Record<string, any>) {
  return { ...publicOrder(o), customerRef: o.app_customer_ref ?? null, refundTo: o.address, metadata: o.metadata ?? null }
}

async function advance(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  if (FINAL.has(o.status)) return o
  // Waiting on a swap: cashout-any.ts moves it, and only then does it have USDC to pay out.
  if (o.status === 'awaiting_deposit' && o.bridge_in_id) return o
  if (o.status === 'awaiting_deposit' && !o.linq_order_id && !o.deposit_tx && new Date(o.deadline).getTime() < Date.now()) {
    // A quote nobody paid: Linq never heard of it. Close it and its payment request.
    const { rows } = await ctx.db.query(
      `update cashout_orders c set status = 'expired', updated_at = now() where c.id = $1 and c.status = 'awaiting_deposit' and c.deposit_tx is null
         and not exists (select 1 from payment_requests p where p.id = c.request_id and p.status in ('paid', 'pending')) returning *`,
      [o.id],
    )
    if (rows[0]?.request_id) await ctx.db.query(`update payment_requests set status = 'expired' where id = $1 and status = 'open'`, [rows[0].request_id])
    return rows[0] ?? o
  }
  if (o.status === 'awaiting_deposit' && o.linq_order_id && new Date(o.deadline).getTime() + 5 * 60_000 < Date.now()) {
    // Well past Linq's window: ask once more, then let it lapse.
    const s = await linq<{ status?: string }>(ctx, `/b2b/status?id=${encodeURIComponent(o.linq_order_id)}`).catch(() => null)
    if (!s?.status || !next(o as any, s.status) || next(o as any, s.status) === 'expired') {
      const { rows } = await ctx.db.query(`update cashout_orders set status = 'expired', linq_status = coalesce($2, linq_status), updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [o.id, s?.status ?? null])
      return rows[0] ?? o
    }
  }
  if (['awaiting_deposit', 'deposited', 'processing'].includes(o.status) && o.linq_order_id) {
    const s = await linq<{ status?: string; amountNGN?: number }>(ctx, `/b2b/status?id=${encodeURIComponent(o.linq_order_id)}`)
    const to = s.status ? next(o as any, s.status) : null
    if (s.status && (to || s.status !== o.linq_status)) {
      const paid = to === 'success' && typeof s.amountNGN === 'number' ? dec(s.amountNGN, 2) : null
      const { rows } = await ctx.db.query(
        `update cashout_orders set status = coalesce($2, status), linq_status = $3, paid_ngn = coalesce($4, paid_ngn), updated_at = now()
         where id = $1 and status in ('awaiting_deposit', 'deposited', 'processing') returning *`,
        [o.id, to, s.status, paid],
      )
      o = rows[0] ?? o
    }
  }
  if (o.status === 'refund_due') o = await findRefund(ctx, o)
  if (o.status === 'refunding') return payBack(ctx, o)
  return o
}

/** Linq returns a failed payout's USDC from the order's deposit account to the paymaster. Find that payment. */
async function findRefund(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)
  if (!n) return o
  const r = await ctx.fetch(`${HORIZON[n.name]}/accounts/${n.paymaster.publicKey()}/payments?order=desc&limit=200`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (!r?.ok) return o
  const j = (await r.json().catch(() => null)) as { _embedded?: { records?: Record<string, any>[] } } | null
  const hit = (j?._embedded?.records ?? []).find(
    (p) => p.type === 'payment' && p.from === o.pay_to && p.to === n.paymaster.publicKey() && p.asset_code === 'USDC' && p.asset_issuer === n.usdcIssuer && p.transaction_successful !== false,
  )
  if (!hit) return o
  const { rows } = await ctx.db.query(
    `update cashout_orders set status = 'refunding', refund_amount = $2, refund_from_tx = $3, updated_at = now() where id = $1 and status in ('refund_due', 'failed') and refund_tx is null returning *`,
    [o.id, String(hit.amount).replace(/\.?0+$/, ''), hit.transaction_hash],
  ).catch(() => ({ rows: [] as Record<string, any>[] }))
  return rows[0] ?? o
}

/** Send a refund that reached the paymaster on to the user, once. */
async function payBack(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)
  if (!n || !o.refund_amount || toUnits(o.refund_amount) <= 0n) return o
  // Claim the refund first so two workers can never pay it twice.
  const claim = await tx(ctx.db, async (c) => {
    const { rows } = await c.query(`update cashout_orders set refund_tx = 'sending', updated_at = now() where id = $1 and status = 'refunding' and refund_tx is null returning *`, [o.id])
    return rows[0] ? track(ctx, `cashout-refund:${o.id}`, c) : null
  })
  if (!claim) return o
  try {
    // A failed payout costs the user nothing: Klyro's fee goes back with Linq's refund.
    // (Only when Klyro collected it: an order Klyro never funded had no fee paid.)
    const back = toUnits(o.refund_amount) + (o.fee_usdc && o.deposit_tx ? toUnits(o.fee_usdc) : 0n)
    const sent = await refundToWallet(ctx, n, tokens(n).USDC.contract, o.address, back, claim)
    const done = await ctx.db.query(`update cashout_orders set status = 'refunded', refund_amount = $3, refund_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash, fromUnits(back)])
    return done.rows[0]
  } catch (e) {
    // Leave it claimed: healTick asks the chain what happened, then finishes or retries it.
    const done = await ctx.db.query(`update cashout_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, `refund to the user failed: ${(e as Error).message.slice(0, 200)}`])
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'cash-out refund failed')
    return done.rows[0]
  }
}

/**
 * Funds Linq once the user has paid Klyro (a cash-out's payment request). Sends the order's USDC
 * from the paymaster to Linq's deposit address; Klyro's fee stays with the paymaster. If that
 * transfer fails, the user gets everything back. Returns null when the request is not a cash-out.
 */
export async function fundCashout(ctx: Ctx, requestId: string, payer: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  // Claim it so it is funded once.
  const { rows, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query(`update cashout_orders set deposit_tx = 'sending', updated_at = now() where request_id = $1 and status = 'awaiting_deposit' and deposit_tx is null returning *`, [requestId])
    return { rows: r.rows, signed: r.rows[0] ? await track(ctx, `cashout-deposit:${r.rows[0].id}`, c) : undefined }
  })
  const o = rows[0]
  if (!o) {
    // Paid after the order lapsed (Linq's window is 10 minutes): Linq will not pay it out, so the
    // USDC must go straight back rather than sit with the paymaster.
    const late = await refundLapsed(ctx, requestId)
    return late ? { status: 'failed' as const, order: late } : null
  }
  return forward(ctx, n, o, payer, signed)
}

/** The same for a cash-out paid with another coin, once it is USDC and priced (cashout-any.ts). Null: already being sent. */
export async function fundConverted(ctx: Ctx, id: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  const { o, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query(`update cashout_orders set deposit_tx = 'sending', updated_at = now() where id = $1 and status = 'awaiting_deposit' and funded_at is not null and deposit_tx is null returning *`, [id])
    return { o: r.rows[0] as Record<string, any> | undefined, signed: r.rows[0] ? await track(ctx, `cashout-deposit:${id}`, c) : undefined }
  })
  return o ? forward(ctx, n, o, o.address, signed) : null
}

/** Opens the Linq order for a claimed cash-out and pays it. If that fails, `payer` gets everything back. */
async function forward(ctx: Ctx, n: StellarDeployment, o: Record<string, any>, payer: string, signed: Parameters<typeof paymasterTransfer>[4]) {
  // Everything the user paid, worked out before Linq's answer can change the order's amount.
  const total = toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)
  let order = o
  let sentHash: string | null = null
  try {
    // Only now, with the user's USDC in hand, does Linq hear of this cash-out.
    if (!order.linq_order_id) order = await placeLinqOrder(ctx, order)
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, order.pay_to, toUnits(order.amount_usdc), signed)
    sentHash = sent.hash
    const up = await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    await tellOrder(ctx, up.rows[0])
    // Linq asked for less than the quote (the rate moved in the user's favour): the rest goes back.
    const extra = toUnits(o.amount_usdc) - toUnits(order.amount_usdc)
    if (extra > 0n) await refundToWallet(ctx, n, tokens(n).USDC.contract, payer, extra).catch((e) => ctx.log.error({ order: o.id, err: (e as Error).message }, 'returning the cash-out difference failed'))
    return { status: 'deposited' as const, order: up.rows[0] }
  } catch (e) {
    if (sentHash) {
      // The USDC reached Linq; only the bookkeeping failed. Never refund money Linq is paying out.
      ctx.log.error({ order: o.id, tx: sentHash, err: (e as Error).message }, 'cash-out funded but not recorded; needs a manual check')
      return { status: 'deposited' as const, order: { ...order, deposit_tx: sentHash } }
    }
    if (!(await neverPaid(ctx, `cashout-deposit:${o.id}`))) {
      // It may have reached Linq, so no refund yet: healTick finds out.
      ctx.log.warn({ order: o.id, err: (e as Error).message }, 'funding the cash-out has an unknown outcome')
      return { status: 'deposited' as const, order }
    }
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'funding the cash-out failed; paying the user back')
    // Handed to the tracked refund (payBack), never sent here untracked: a send whose outcome is unknown could
    // otherwise be repeated, and one that failed outright is retried by the worker instead of being forgotten.
    const why = e instanceof ApiError ? e.message : 'Could not reach the payout provider.'
    let up = await ctx.db.query(
      `update cashout_orders set status = 'refunding', deposit_tx = null, refund_amount = $2, refund_tx = null, error = $3, updated_at = now() where id = $1 returning *`,
      [o.id, fromUnits(total), `${why} Refunding.`],
    )
    const paid = await payBack(ctx, up.rows[0]).catch(() => up.rows[0])
    up = { ...up, rows: [paid ?? up.rows[0]] }
    await tellOrder(ctx, up.rows[0])
    return { status: 'failed' as const, order: up.rows[0] }
  }
}

/**
 * A Connect app's payout deposit reached the deposit account (worker, from depositTick). The app must
 * send the amount plus Klyro's fee; Klyro forwards the amount to Linq and pays back any extra.
 * Too little, or an order that is no longer waiting, is sent back in full.
 */
export async function fundAppPayout(ctx: Ctx, kp: import('@stellar/stellar-sdk').Keypair, o: Record<string, any>, received: string, txHash: string) {
  const n = stellarNet(ctx)!
  const from = { ...n, paymaster: kp }
  const need = toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)
  const got = toUnits(received)
  const claim = await ctx.db.query(`update cashout_orders set deposit_tx = 'sending', updated_at = now() where id = $1 and status = 'awaiting_deposit' and deposit_tx is null returning *`, [o.id])
  if (!claim.rowCount || got < need) {
    const back = await paymasterTransfer(from, tokens(n).USDC.contract, o.address, got)
    if (claim.rowCount) {
      const up = await ctx.db.query(`update cashout_orders set status = 'failed', deposit_tx = null, error = $2, updated_at = now() where id = $1 returning *`, [o.id, `Paid ${received} USDC but ${fromUnits(need)} was due; sent back.`])
      await notifyApp(ctx, up.rows[0]).catch(() => {})
    }
    return { forwarded: false, tx: back.hash, note: got < need ? 'underpaid; sent back' : 'order no longer waiting; sent back' }
  }
  const sent = await paymasterTransfer(from, tokens(n).USDC.contract, o.pay_to, toUnits(o.amount_usdc), await track(ctx, `app-payout:${o.id}`))
  const up = await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, txHash])
  await notifyApp(ctx, up.rows[0]).catch(() => {})
  if (got > need) await paymasterTransfer(from, tokens(n).USDC.contract, o.address, got - need).catch((e) => ctx.log.error({ order: o.id, err: (e as Error).message }, 'returning the overpayment failed'))
  return { forwarded: true, tx: sent.hash, note: got > need ? 'overpayment sent back' : null }
}

/** Follows open orders (worker). */
/**
 * A cash-out paid after its order lapsed: nothing went to Linq, so everything paid (amount and fee)
 * goes back to whoever paid. Claimed once (refund_tx = 'sending'), so it can never be paid back twice.
 */
async function refundLapsed(ctx: Ctx, requestId: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  const { rows } = await ctx.db.query(
    `update cashout_orders c set status = 'refunding', refund_tx = 'sending', updated_at = now()
       from payment_requests p
      where c.request_id = $1 and p.id = c.request_id and p.status = 'paid' and p.paid_by is not null
        and c.status in ('awaiting_deposit', 'expired', 'failed', 'processing', 'refund_due') and c.deposit_tx is null and c.refund_tx is null
      returning c.*, p.amount as paid_amount, p.paid_by`,
    [requestId],
  )
  const o = rows[0]
  if (!o) return null
  try {
    const sent = await refundToWallet(ctx, n, tokens(n).USDC.contract, o.paid_by, toUnits(o.paid_amount), await track(ctx, `cashout-lapsed:${o.id}`))
    const up = await ctx.db.query(`update cashout_orders set status = 'refunded', refund_amount = $2, refund_tx = $3, error = 'Paid after the cash-out timed out; refunded.', updated_at = now() where id = $1 returning *`, [o.id, o.paid_amount, sent.hash])
    await event(ctx, { address: o.paid_by, kind: 'cashout', title: `Cash-out timed out: ${o.paid_amount} USDC refunded`, detail: { orderId: o.id }, txHash: sent.hash, status: 'failed' })
    await tellOrder(ctx, up.rows[0])
    return up.rows[0]
  } catch (e) {
    // Unknown whether it went out: healTick finds out before anything is sent again.
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'refunding a lapsed cash-out failed; needs a manual check')
    const up = await ctx.db.query(`update cashout_orders set status = 'failed', error = $2, updated_at = now() where id = $1 returning *`, [o.id, `lapsed cash-out refund failed: ${(e as Error).message.slice(0, 150)}`])
    return up.rows[0]
  }
}

/**
 * Paid but never forwarded to Linq: pay them back. The payment itself normally forwards or refunds
 * at once; this catches what it missed, 30 seconds after payment (a forward in progress holds
 * deposit_tx = 'sending', so it is never refunded too). `address` narrows it to one wallet.
 */
export async function refundStranded(ctx: Ctx, address?: string) {
  const lapsed = await ctx.db.query(
    `select c.request_id from cashout_orders c join payment_requests p on p.id = c.request_id
      where c.status in ('awaiting_deposit', 'expired', 'failed', 'processing', 'refund_due') and c.deposit_tx is null and c.refund_tx is null
        and p.status = 'paid' and p.paid_at < now() - interval '30 seconds' and ($1::text is null or c.address = $1) limit 20`,
    [address ?? null],
  )
  for (const r of lapsed.rows) await refundLapsed(ctx, r.request_id).catch((e) => ctx.log.warn({ request: r.request_id, err: (e as Error).message }, 'stranded cash-out refund failed'))
}

export async function cashoutTick(ctx: Ctx) {
  if (cashoutOff(ctx)) return
  await (await import('./cashout-any')).convertTick(ctx).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'following converted cash-outs failed'))
  await refundStranded(ctx)
  // Never paid, but shown as paying out (Linq's "processing" misread before the fix): they lapsed.
  await ctx.db.query(
    `update cashout_orders c set status = 'expired', error = null, updated_at = now()
      where c.status in ('processing', 'refund_due') and c.deposit_tx is null and c.refund_tx is null and c.deadline < now()
        and not exists (select 1 from payment_requests p where p.id = c.request_id and p.status in ('paid', 'pending'))`,
  )
  const { rows } = await ctx.db.query(
    // Whoever waited longest since the last look goes first, so many open orders can't hide one another.
    `update cashout_orders set checked_at = now() where id in (
       select id from cashout_orders where status in ('deposited', 'processing', 'refund_due') or (status = 'refunding' and refund_tx is null) or (status = 'awaiting_deposit' and deadline < now() and bridge_in_id is null)
        order by checked_at nulls first, updated_at limit 20) returning *`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'cash-out refresh failed'))
  // No refund a day after a failure: nothing was deposited (or a person must look). Stop watching.
  const stale = await ctx.db.query(`update cashout_orders set status = 'failed', error = coalesce(error, 'no refund arrived within a day'), updated_at = now() where status = 'refund_due' and updated_at < now() - interval '1 day' returning *`)
  for (const o of stale.rows) if (o.app_id) await notifyApp(ctx, o).catch(() => {})
  for (const o of stale.rows) await notifyVia(ctx, o)
  // Linq's refund can arrive after the day: money paid to Linq and returned late still goes back to its owner.
  const late = await ctx.db.query(`select * from cashout_orders where status = 'failed' and refund_tx is null and deposit_tx is not null and deposit_tx <> 'sending' and error = 'no refund arrived within a day' and updated_at > now() - interval '30 days' order by updated_at limit 10`)
  for (const o of late.rows) {
    const found = await findRefund(ctx, o).catch(() => o)
    if (found.status === 'refunding') await payBack(ctx, found).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'late cash-out refund failed'))
  }
}

/**
 * Linq's webhook, one URL for every Linq order (POST /v1/webhooks/linq):
 * X-Linq-Signature = "sha256=" + hex HMAC-SHA256(LINQ_WEBHOOK_SECRET, raw body). Each event is sent
 * once, and the payload is never trusted: the order is re-read from Linq. Linq order IDs are looked
 * up in every table that holds Linq orders; new order types add their lookup here.
 */
export async function linqWebhook(ctx: Ctx, raw: string, signature: string | undefined) {
  const secret = ctx.cfg.LINQ_WEBHOOK_SECRET
  if (!secret) throw unavailable('Webhooks are not configured.', 'not_configured')
  const want = Buffer.from('sha256=' + createHmac('sha256', secret).update(raw).digest('hex'))
  const got = Buffer.from(signature ?? '')
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new ApiError(401, 'unauthorized', 'Bad webhook signature.')
  let ev: { event?: string; orderId?: string }
  try {
    ev = JSON.parse(raw)
  } catch {
    throw bad('Webhook body must be JSON.')
  }
  if (!ev.orderId) return { ok: true, matched: false }
  await ctx.db.query('insert into webhook_events (provider, event_id, order_ref) values ($1,$2,$3) on conflict do nothing', ['linq', `${ev.orderId}:${ev.event ?? ''}:${randomUUID()}`, ev.orderId]).catch(() => {})
  // Stellar cash-outs.
  const { rows } = await ctx.db.query('select * from cashout_orders where linq_order_id = $1', [ev.orderId])
  if (rows[0]) {
    if (!cashoutOff(ctx)) await refresh(ctx, rows[0]).catch((e) => ctx.log.warn({ order: rows[0].id, err: (e as Error).message }, 'cash-out webhook refresh failed'))
    return { ok: true, matched: true }
  }
  // Naira purchases (imported here, not at the top: onramp.ts imports this module).
  const { onrampWebhook } = await import('./onramp')
  if (await onrampWebhook(ctx, ev.orderId)) return { ok: true, matched: true }
  ctx.log.warn({ orderId: ev.orderId, event: ev.event }, 'Linq webhook for an unknown order')
  return { ok: true, matched: false }
}

/** The cash-out rate for a screen: answers at once, at most about 30 seconds old while the `rates` worker runs. A cash-out is priced at the live rate (quotePayout). */
export const cashoutRateShown = (ctx: Ctx) =>
  shown(ctx, 'linq:cashoutrate', 25, 900, async () => {
    const r = await linq<{ rate?: number }>(ctx, '/b2b/rate', { auth: false })
    if (typeof r.rate !== 'number' || r.rate < 100 || r.rate > 100_000) throw unavailable('The naira rate is not available right now.', 'cashout_unavailable')
    return r.rate
  })

/** Keeps the shown rates and the bank list warm (worker), so nobody waits for Linq to open a naira screen. */
export async function ratesTick(ctx: Ctx) {
  if (!cashoutOff(ctx)) await Promise.allSettled([cashoutRateShown(ctx), banks(ctx)])
  const { onrampOff, onrampRateShown } = await import('./onramp')
  if (!onrampOff(ctx)) await onrampRateShown(ctx).catch(() => {})
}

/** Supported banks (from Linq), cached for a day. */
export const nairaBanks = (ctx: Ctx) => banks(ctx)

/** The name the bank holds for an account, or a 'bank_not_found' error. */
export async function verifyBank(ctx: Ctx, bankCode: string, accountNumber: string) {
  const v = await linq<{ accountName?: string }>(ctx, '/b2b/verifybank', { method: 'POST', body: { bankCode, accountNumber } })
  if (!v.accountName) throw bad('The bank did not recognise that account.', 'bank_not_found')
  return v.accountName
}

/**
 * Opens a naira payout through Linq: checks the account name with the bank, then returns Linq's
 * order with a fresh deposit address for the USDC (10 minutes). Payout follows what actually arrives.
 * A failed payout's USDC comes back to the paymaster, and Klyro sends it on to `owner`.
 */
/** Where a quote keeps the full account number until it is paid: never in the database. */
export const ACCT = (id: string) => `cashout:acct:${id}`
const QUOTE_MINUTES = 30

/**
 * A user's cash-out before anything reaches Linq: the bank account is checked (the name comes
 * from the bank) and the naira priced at Linq's rate. Linq gets the order once the user has paid.
 */
export async function quotePayout(ctx: Ctx, p: { bankCode: string; accountNumber: string; amountNgn: number; owner: string }) {
  const n = stellarNet(ctx)!
  const amountNgn = Math.round(p.amountNgn * 100) / 100
  const bank = (await banks(ctx)).find((b) => b.code === p.bankCode)
  if (!bank) throw bad('Klyro cannot pay out to that bank.')
  const [accountName, r] = await Promise.all([verifyBank(ctx, p.bankCode, p.accountNumber), linq<{ rate?: number }>(ctx, '/b2b/rate', { auth: false })])
  await screenPayout(ctx, { address: p.owner, bankCode: p.bankCode, accountNumber: p.accountNumber, accountName })
  const rate = r.rate
  if (typeof rate !== 'number' || rate < 100 || rate > 100_000) throw unavailable('The naira rate is not available right now.', 'cashout_unavailable')
  // USDC that buys the naira at this rate, rounded up to whole cents: Linq prices orders in cents
  // and rounds up, so a 7-place quote fell just short of what it asked for (and the cash-out was refunded).
  const units = BigInt(Math.ceil((amountNgn / rate) * 100)) * 100_000n
  if (units <= 0n) throw bad('That amount is too small.')
  const id = `cso_${randomToken(8)}`
  const { rows } = await ctx.db.query(
    `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, account_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'', now() + make_interval(mins => $11), $12) returning *`,
    [id, p.owner, n.name, dec(amountNgn, 2), fromUnits(units), dec(rate, 2), p.bankCode, bank.name, p.accountNumber.slice(-4), accountName, QUOTE_MINUTES, accountKey(ctx, p.bankCode, p.accountNumber)],
  )
  await ctx.redis.set(ACCT(id), p.accountNumber, 'EX', QUOTE_MINUTES * 60 + 3600)
  return rows[0]
}

/** Opens the Linq order for a paid quote. Throws (and the caller refunds) if Linq wants more than was paid. */
async function placeLinqOrder(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)!
  const accountNumber = await ctx.redis.get(ACCT(o.id))
  if (!accountNumber) throw unavailable('The bank details for this cash-out expired.', 'cashout_unavailable')
  const l = await linq<{ id?: string; walletAddress?: string; coinType?: string; chain?: string; amountStableCoin?: number; amountNGN?: number; rate?: number }>(ctx, '/b2b/offramp', {
    method: 'POST',
    body: {
      amountNGN: Number(o.amount_ngn),
      chain: 'stellar',
      coin: 'usdc',
      manualDeposit: true,
      bankAccount: accountNumber,
      bankCode: o.bank_code,
      bankName: o.bank_name,
      accountName: o.account_name,
      currency: 'NGN',
      refundAddress: n.paymaster.publicKey(),
      customerRef: o.app_id ? `${o.app_id}:${o.app_customer_ref ?? ''}`.slice(0, 120) : o.address,
      idempotencyKey: o.id,
    },
  })
  if (l.chain !== 'stellar' || l.coinType !== `USDC:${n.usdcIssuer}` || !l.id || !l.walletAddress || !/^G[A-Z2-7]{55}$/.test(l.walletAddress))
    throw unavailable('The naira payment provider answered with a deposit Klyro cannot pay safely.', 'cashout_unavailable')
  const need = toUnits(dec(l.amountStableCoin, 7))
  if (need <= 0n) throw unavailable('The naira payment provider gave an unusable amount.', 'cashout_unavailable')
  // A few cents' difference (Linq's own rounding, a tiny rate move) comes out of Klyro's fee rather
  // than cancelling the cash-out. More than the fee covers means the rate really moved.
  if (need > toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)) throw unavailable('The naira rate moved before your cash-out reached the bank.', 'rate_moved')
  // What Klyro covered comes off its fee, so amount + fee is still exactly what the user paid
  // (and what a refund returns).
  const short = need > toUnits(o.amount_usdc) ? need - toUnits(o.amount_usdc) : 0n
  const fee = o.fee_usdc ? toUnits(o.fee_usdc) - short : 0n
  const { rows } = await ctx.db.query(
    `update cashout_orders set linq_order_id = $2, pay_to = $3, amount_usdc = $4, rate = $5, fee_usdc = $6, deadline = now() + interval '10 minutes', updated_at = now() where id = $1 returning *`,
    [o.id, l.id, l.walletAddress, fromUnits(need), dec(l.rate ?? o.rate, 2), o.fee_usdc ? (fee > 0n ? fromUnits(fee) : null) : null],
  )
  await ctx.redis.del(ACCT(o.id)).catch(() => {})
  return rows[0]
}

export async function openPayout(ctx: Ctx, p: { bankCode: string; accountNumber: string; amountNgn: number; owner: string; appId?: string; appCustomerRef?: string; metadata?: unknown; idempotencyKey?: string }) {
  const n = stellarNet(ctx)!
  const amountNgn = Math.round(p.amountNgn * 100) / 100
  const bank = (await banks(ctx)).find((b) => b.code === p.bankCode)
  if (!bank) throw bad('Klyro cannot pay out to that bank.')
  // The name on the account comes from the bank, never from the caller.
  const accountName = await verifyBank(ctx, p.bankCode, p.accountNumber)
  await screenPayout(ctx, { address: p.owner, appId: p.appId, customerRef: p.appCustomerRef, bankCode: p.bankCode, accountNumber: p.accountNumber, accountName })
  const id = `cso_${randomToken(8)}`
  const o = await linq<{ id?: string; walletAddress?: string; coinType?: string; chain?: string; amountStableCoin?: number; amountNGN?: number; rate?: number }>(ctx, '/b2b/offramp', {
    method: 'POST',
    body: {
      amountNGN: amountNgn,
      chain: 'stellar',
      coin: 'usdc',
      // Payout follows what actually arrives, so a short deposit can never be paid in full.
      manualDeposit: true,
      bankAccount: p.accountNumber,
      bankCode: p.bankCode,
      bankName: bank.name,
      accountName,
      currency: 'NGN',
      refundAddress: n.paymaster.publicKey(),
      customerRef: p.appId ? `${p.appId}:${p.appCustomerRef ?? ''}`.slice(0, 120) : p.owner,
      idempotencyKey: id,
    },
  })
  // Check everything before showing an address: funds sent to the wrong place are lost.
  if (o.chain !== 'stellar' || o.coinType !== `USDC:${n.usdcIssuer}` || !o.id || !o.walletAddress || !/^G[A-Z2-7]{55}$/.test(o.walletAddress))
    throw unavailable('The naira payment provider answered with a deposit Klyro cannot pay safely.', 'cashout_unavailable')
  const usdc = dec(o.amountStableCoin, 7)
  if (toUnits(usdc) <= 0n) throw unavailable('The naira payment provider gave an unusable amount.', 'cashout_unavailable')
  const { rows } = await ctx.db.query(
    `insert into cashout_orders (id, address, network, linq_order_id, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, app_id, app_customer_ref, metadata, idempotency_key, account_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now() + interval '10 minutes', $13, $14, $15, $16, $17) returning *`,
    [id, p.owner, n.name, o.id, dec(o.amountNGN ?? amountNgn, 2), usdc, dec(o.rate, 2), p.bankCode, bank.name, p.accountNumber.slice(-4), accountName, o.walletAddress, p.appId ?? null, p.appCustomerRef ?? null, p.metadata === undefined ? null : JSON.stringify(p.metadata), p.idempotencyKey ?? null, accountKey(ctx, p.bankCode, p.accountNumber)],
  )
  return rows[0]
}

/** Klyro's fee on a cash-out of `amount` USDC, as a decimal string; null when it rounds to nothing. `least`: the minimum, for the app's own cash-outs. */
export function cashoutFee(ctx: Ctx, amount: string, least = 0): string | null {
  if (ctx.cfg.STELLAR_CASHOUT_FEE_BPS === 0) return null
  const pct = (toUnits(amount) * BigInt(ctx.cfg.STELLAR_CASHOUT_FEE_BPS)) / 10_000n
  const cap = toUnits(String(ctx.cfg.STELLAR_CASHOUT_FEE_MAX_USDC))
  const min = toUnits(String(least))
  const wanted = pct > min ? pct : min
  const units = wanted < cap ? wanted : cap
  return units > 0n ? fromUnits(units) : null
}

export const bankFields = { bankCode: z.string().regex(/^\d{3,6}$/), accountNumber: z.string().regex(/^\d{10}$/, 'Account numbers are 10 digits.') }

