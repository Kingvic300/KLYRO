/**
 * Cashing out USDC from a Klyro account on Stellar to a Nigerian bank account, through Linq
 * for Business (B2B offramp, https://switch.uselinq.xyz/llms-full.txt).
 *
 *   1. POST /accounts/:address/cashout: Klyro checks the bank account with Linq, then creates a
 *      Linq order for an exact naira amount. Linq answers with a fresh G deposit account and the
 *      USDC to send; the order lapses after 10 minutes.
 *   2. The user sends that transfer like any other: review, passkey, Klyro's rules and limits.
 *      /prepare adds Klyro's cash-out fee to the same batch.
 *   3. POST /accounts/:address/cashout/:id/deposit tells Klyro the transaction hash.
 *   4. The worker (and Linq's signed webhook at POST /v1/webhooks/linq) follow the order. Linq refunds a failed payout to a
 *      G account (a contract account can't receive it there): Klyro's paymaster, which already
 *      holds a USDC trustline. Klyro then pays the user back once.
 *
 * Linq is mainnet only and every order moves real money. Off unless LINQ_ENABLED=1, LINQ_API_KEY
 * is set and Stellar runs on mainnet. The browser never talks to Linq.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound, unavailable } from '../lib/errors'
import { body } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { randomToken } from '../lib/encoding'
import { paymasterTransfer } from './core'
import { fromUnits, toUnits } from './actions'
import { stellarNet, tokens, type StellarDeployment } from './net'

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
async function banks(ctx: Ctx) {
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

export function publicOrder(o: Record<string, any>) {
  return {
    id: o.id,
    amountNgn: o.amount_ngn,
    amountUsdc: o.amount_usdc,
    rate: o.rate,
    bank: { name: o.bank_name, code: o.bank_code, accountLast4: o.account_last4, accountName: o.account_name },
    // Users and apps pay Klyro, never Linq directly: Klyro forwards the deposit and keeps its fee.
    klyroFeeUsdc: o.fee_usdc ?? null,
    status: o.status as Status,
    depositTx: o.deposit_tx,
    paidNgn: o.paid_ngn,
    refund: o.refund_amount ? { amount: o.refund_amount, tx: o.refund_tx } : null,
    error: o.error,
    deadline: o.deadline,
    createdAt: o.created_at,
  }
}

/** Linq's status string → order status. Linq's states are free text; anything unknown leaves the order as it is. */
function next(o: { status: Status; deposit_tx: string | null }, linqStatus: string): Status | null {
  const s = linqStatus.trim().toLowerCase()
  // Funds may be at Linq once the user reported a deposit or Linq saw one.
  const funded = !!o.deposit_tx || o.status === 'deposited' || o.status === 'processing'
  if (s === 'disbursed' || s === 'settled in treasury') return 'success'
  if (s.startsWith('processing')) return 'processing'
  if (s.startsWith('timeout')) return funded ? 'refund_due' : 'expired'
  // A failure may come after a deposit Klyro never saw (between two checks, or an app paying directly):
  // watch for Linq's refund. The worker gives up after a day if none arrives.
  if (s === 'failed') return 'refund_due'
  return null
}

/** Reads Linq's view of an order and moves it on; pays back a refunded cash-out. Returns the row. */
export async function refresh(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  const before = o.status
  const after = await advance(ctx, o)
  if (after.app_id && after.status !== before) await notifyApp(ctx, after).catch((e) => ctx.log.warn({ order: after.id, err: (e as Error).message }, 'app webhook enqueue failed'))
  return after
}

/** Tells a Connect app its payout changed (signed webhook, retried by the webhook worker). */
async function notifyApp(ctx: Ctx, o: Record<string, any>) {
  const { rows } = await ctx.db.query('select webhook_url, webhook_secret from dev_apps where id = $1 and revoked_at is null', [o.app_id])
  if (!rows[0]?.webhook_url) return
  const { enqueueWebhook } = await import('./webhooks')
  await enqueueWebhook(ctx, rows[0].webhook_url, rows[0].webhook_secret, `naira.payout.${o.status}`, appPayout(o))
}

/** A payout as a Connect app sees it. */
export function appPayout(o: Record<string, any>) {
  return { ...publicOrder(o), customerRef: o.app_customer_ref ?? null, refundTo: o.address, metadata: o.metadata ?? null }
}

async function advance(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  if (FINAL.has(o.status)) return o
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
    `update cashout_orders set status = 'refunding', refund_amount = $2, refund_from_tx = $3, updated_at = now() where id = $1 and status = 'refund_due' returning *`,
    [o.id, String(hit.amount).replace(/\.?0+$/, ''), hit.transaction_hash],
  ).catch(() => ({ rows: [] as Record<string, any>[] }))
  return rows[0] ?? o
}

/** Send a refund that reached the paymaster on to the user, once. */
async function payBack(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)
  if (!n || !o.refund_amount || toUnits(o.refund_amount) <= 0n) return o
  // Claim the refund first so two workers can never pay it twice.
  const { rows } = await ctx.db.query(`update cashout_orders set refund_tx = 'sending', updated_at = now() where id = $1 and status = 'refunding' and refund_tx is null returning *`, [o.id])
  if (!rows[0]) return o
  try {
    // A failed payout costs the user nothing: Klyro's fee goes back with Linq's refund.
    // (Only when Klyro collected it: an order Klyro never funded had no fee paid.)
    const back = toUnits(o.refund_amount) + (o.fee_usdc && o.deposit_tx ? toUnits(o.fee_usdc) : 0n)
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, o.address, back)
    const done = await ctx.db.query(`update cashout_orders set status = 'refunded', refund_amount = $3, refund_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash, fromUnits(back)])
    return done.rows[0]
  } catch (e) {
    // Leave it claimed: a payment that may have gone through must be checked by a person, not retried.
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
  const { rows } = await ctx.db.query(`update cashout_orders set deposit_tx = 'sending', updated_at = now() where request_id = $1 and status = 'awaiting_deposit' and deposit_tx is null returning *`, [requestId])
  const o = rows[0]
  if (!o) return null
  try {
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, o.pay_to, toUnits(o.amount_usdc))
    const up = await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    return { status: 'deposited' as const, order: up.rows[0] }
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'funding the cash-out failed; paying the user back')
    const total = toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)
    const back = await paymasterTransfer(n, tokens(n).USDC.contract, payer, total).catch(() => null)
    const up = await ctx.db.query(
      `update cashout_orders set status = $2, deposit_tx = null, refund_amount = $3, refund_tx = $4, error = $5, updated_at = now() where id = $1 returning *`,
      [o.id, back ? 'refunded' : 'failed', fromUnits(total), back?.hash ?? null, back ? 'Could not reach the payout provider; refunded.' : `funding failed and the refund failed too: ${(e as Error).message.slice(0, 150)}`],
    )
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
  const sent = await paymasterTransfer(from, tokens(n).USDC.contract, o.pay_to, toUnits(o.amount_usdc))
  const up = await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, txHash])
  await notifyApp(ctx, up.rows[0]).catch(() => {})
  if (got > need) await paymasterTransfer(from, tokens(n).USDC.contract, o.address, got - need).catch((e) => ctx.log.error({ order: o.id, err: (e as Error).message }, 'returning the overpayment failed'))
  return { forwarded: true, tx: sent.hash, note: got > need ? 'overpayment sent back' : null }
}

/** Follows open orders (worker). */
export async function cashoutTick(ctx: Ctx) {
  if (cashoutOff(ctx)) return
  const { rows } = await ctx.db.query(
    `select * from cashout_orders where status in ('deposited', 'processing', 'refund_due') or (status = 'refunding' and refund_tx is null) or (status = 'awaiting_deposit' and deadline < now()) order by updated_at limit 20`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'cash-out refresh failed'))
  // No refund a day after a failure: nothing was deposited (or a person must look). Stop watching.
  const stale = await ctx.db.query(`update cashout_orders set status = 'failed', error = coalesce(error, 'no refund arrived within a day'), updated_at = now() where status = 'refund_due' and updated_at < now() - interval '1 day' returning *`)
  for (const o of stale.rows) if (o.app_id) await notifyApp(ctx, o).catch(() => {})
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
export async function openPayout(ctx: Ctx, p: { bankCode: string; accountNumber: string; amountNgn: number; owner: string; appId?: string; appCustomerRef?: string; metadata?: unknown; idempotencyKey?: string }) {
  const n = stellarNet(ctx)!
  const amountNgn = Math.round(p.amountNgn * 100) / 100
  const bank = (await banks(ctx)).find((b) => b.code === p.bankCode)
  if (!bank) throw bad('Klyro cannot pay out to that bank.')
  // The name on the account comes from the bank, never from the caller.
  const accountName = await verifyBank(ctx, p.bankCode, p.accountNumber)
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
    `insert into cashout_orders (id, address, network, linq_order_id, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, app_id, app_customer_ref, metadata, idempotency_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now() + interval '10 minutes', $13, $14, $15, $16) returning *`,
    [id, p.owner, n.name, o.id, dec(o.amountNGN ?? amountNgn, 2), usdc, dec(o.rate, 2), p.bankCode, bank.name, p.accountNumber.slice(-4), accountName, o.walletAddress, p.appId ?? null, p.appCustomerRef ?? null, p.metadata === undefined ? null : JSON.stringify(p.metadata), p.idempotencyKey ?? null],
  )
  return rows[0]
}

/** Klyro's fee on a cash-out of `amount` USDC, as a decimal string; null when it rounds to nothing. */
export function cashoutFee(ctx: Ctx, amount: string): string | null {
  const units = (toUnits(amount) * BigInt(ctx.cfg.STELLAR_CASHOUT_FEE_BPS)) / 10_000n
  return units > 0n ? fromUnits(units) : null
}

const bankFields = { bankCode: z.string().regex(/^\d{3,6}$/), accountNumber: z.string().regex(/^\d{10}$/, 'Account numbers are 10 digits.') }

export function cashoutRoutes(ctx: Ctx, requireStellar: MiddlewareHandler, record: (address: string, title: string, detail: unknown) => Promise<void>) {
  const r = new Router<{ Variables: { stellarAddress: string; ipHash: string } }>()
  const on = (): StellarDeployment => {
    const why = cashoutOff(ctx)
    if (why) throw unavailable(why, 'cashout_off')
    return stellarNet(ctx)!
  }

  r.get('/cashout/options', async (c) => {
    const why = cashoutOff(ctx)
    if (why) return c.json({ enabled: false, reason: why, banks: [], rate: null, feeBps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS })
    const [list, rate] = await Promise.all([banks(ctx), linq<{ rate?: number }>(ctx, '/b2b/rate', { auth: false }).catch(() => null)])
    return c.json({ enabled: true, banks: list, rate: typeof rate?.rate === 'number' ? rate.rate : null, feeBps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS })
  })

  r.post('/accounts/:address/cashout/verify-bank', requireStellar, async (c) => {
    on()
    await rateLimit(ctx.redis, `cashout:vb:${c.get('stellarAddress')}`, 20, 3600)
    const i = await body(c, z.object(bankFields))
    const v = await linq<{ accountName?: string; bankName?: string }>(ctx, '/b2b/verifybank', { method: 'POST', body: { bankCode: i.bankCode, accountNumber: i.accountNumber } })
    if (!v.accountName) throw bad('The bank did not recognise that account.', 'bank_not_found')
    return c.json({ accountName: v.accountName, bankName: v.bankName ?? null })
  })

  r.post('/accounts/:address/cashout', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const n = on()
    await rateLimit(ctx.redis, `cashout:q:${address}`, 10, 3600)
    const i = await body(c, z.object({ ...bankFields, amountNgn: z.number().min(100).max(ctx.cfg.LINQ_MAX_NGN) }))
    const opened = await openPayout(ctx, { bankCode: i.bankCode, accountNumber: i.accountNumber, amountNgn: i.amountNgn, owner: address })
    const usdc = opened.amount_usdc as string
    const fee = cashoutFee(ctx, usdc)
    const total = fromUnits(toUnits(usdc) + (fee ? toUnits(fee) : 0n))
    // The user pays Klyro the amount and the fee, tied to this order; Klyro then funds Linq.
    const requestId = randomToken(9)
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5,$6)`, [requestId, n.name, n.paymaster.publicKey(), total, `Klyro cash-out ${opened.id}`, opened.deadline ?? new Date(Date.now() + 30 * 60_000)])
    const row = (await ctx.db.query(`update cashout_orders set fee_usdc = $2, request_id = $3 where id = $1 returning *`, [opened.id, fee, requestId])).rows[0]
    return c.json({ order: publicOrder(row), klyroFee: fee ? { asset: 'USDC', amount: fee, bps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS } : null, requestId, action: { type: 'transfer', asset: 'USDC', to: n.paymaster.publicKey(), amount: total } }, 201)
  })

  r.post('/accounts/:address/cashout/:id/deposit', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    on()
    const i = await body(c, z.object({ txHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    const { rows } = await ctx.db.query('select * from cashout_orders where id = $1 and address = $2 and app_id is null', [c.req.param('id'), address])
    const o = rows[0]
    if (!o) throw notFound()
    // Paid to Klyro: Klyro recorded the deposit itself when it funded Linq.
    if (o.status !== 'awaiting_deposit' || o.request_id) return c.json({ order: publicOrder(o) })
    // Only a confirmed transfer from this account, of this amount, to this order's address counts.
    const paid = await ctx.db.query(
      `select 1 from stellar_events where tx_hash = $1 and address = $2 and status = 'confirmed' and detail->'action'->>'to' = $3 and detail->'action'->>'amount' = $4 and detail->'action'->>'asset' = 'USDC'`,
      [i.txHash, address, o.pay_to, o.amount_usdc],
    )
    if (!paid.rowCount) throw bad('That transaction is not this cash-out deposit.', 'not_deposit')
    const up = await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [o.id, i.txHash])
    await record(address, `Cash-out started: ₦${o.amount_ngn} to ${o.bank_name} ••${o.account_last4}`, { orderId: o.id, tx: i.txHash })
    return c.json({ order: publicOrder(up.rows[0] ?? o) })
  })

  r.get('/accounts/:address/cashout', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from cashout_orders where address = $1 and app_id is null order by created_at desc limit 50', [c.get('stellarAddress')])
    return c.json({ items: rows.map(publicOrder) })
  })

  r.get('/accounts/:address/cashout/:id', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from cashout_orders where id = $1 and address = $2 and app_id is null', [c.req.param('id'), c.get('stellarAddress')])
    if (!rows[0]) throw notFound()
    const o = cashoutOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return c.json({ order: publicOrder(o) })
  })

  return r
}
