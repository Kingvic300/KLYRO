/**
 * Buying USDC with naira for a Klyro account on Stellar, through Linq for Business (B2B onramp,
 * https://switch.uselinq.xyz/llms-full.txt).
 *
 *   1. Once per account: POST /accounts/:address/onramp/customer provisions a Linq customer and
 *      verifies the NIN with Linq. The NIN goes to Linq and is never stored or logged here.
 *   2. POST /accounts/:address/onramp: an order for an amount of USDC at Linq's NGN-per-USD rate.
 *      Linq answers with a bank account to pay the naira into, valid until expiresAt.
 *   3. Linq can only deliver to a G account, and a Klyro account is a contract, so Linq delivers
 *      to the paymaster. Klyro forwards the USDC (less its fee) to the account only once Linq
 *      reports the order completed AND a matching, unclaimed USDC payment has reached the
 *      paymaster on-chain. Each payment can be claimed by one order only.
 *
 * Mainnet only, every order moves real money. Off unless cash-out is on (LINQ_ENABLED=1, a key,
 * Stellar mainnet) and STELLAR_ONRAMP_ENABLED is not 0.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound, unavailable } from '../lib/errors'
import { body } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { randomToken } from '../lib/encoding'
import { paymasterTransfer } from './core'
import { fromUnits, toUnits } from './actions'
import { stellarNet, tokens } from './net'
import { HORIZON, cashoutOff, dec, linq } from './cashout'

type Status = 'awaiting_payment' | 'processing' | 'received' | 'delivered' | 'failed' | 'expired' | 'refunding' | 'refunded'
const FINAL = new Set<Status>(['delivered', 'failed', 'expired', 'refunded'])

export function onrampOff(ctx: Ctx): string | null {
  const why = cashoutOff(ctx)
  if (why) return why.replace('Cash-out to a bank', 'Buying with naira')
  if (!ctx.cfg.STELLAR_ONRAMP_ENABLED) return 'Buying with naira is not enabled on this deployment.'
  return null
}

/** Klyro's reference for an account at Linq: stable, and reveals nothing about the address. */
const customerRef = (address: string) => `kly_${createHash('sha256').update(address).digest('hex').slice(0, 24)}`

/** Klyro's fee on `usdc` delivered, in base units. */
const feeUnits = (ctx: Ctx, usdc: bigint) => (usdc * BigInt(ctx.cfg.STELLAR_ONRAMP_FEE_BPS)) / 10_000n

export function publicOrder(o: Record<string, any>) {
  return {
    id: o.id,
    amountUsdc: o.amount_usdc,
    feeUsdc: o.fee_usdc,
    deliverUsdc: o.deliver_usdc,
    amountNgn: o.amount_ngn,
    linqFeeNgn: o.linq_fee_ngn,
    rate: o.rate,
    payTo: { bank: o.pay_bank, accountNumber: o.pay_account, accountName: o.pay_account_name },
    expiresAt: o.expires_at,
    status: o.status as Status,
    deliveredTx: o.delivered_tx && o.delivered_tx !== 'sending' ? o.delivered_tx : null,
    error: o.error,
    createdAt: o.created_at,
  }
}

/** Linq's onramp status (free text) → order status; null leaves the order as it is. */
function next(s: string): Status | null {
  const v = s.trim().toLowerCase()
  if (v === 'completed') return 'received'
  if (v === 'fiat received' || v.startsWith('processing: in crypto') || v.startsWith('processing: sending') || v === 'crypto confirmed') return 'processing'
  if (v === 'failed') return 'failed'
  if (v === 'expired') return 'expired'
  if (v.includes('fiat refund')) return v === 'fiat refunded' ? 'refunded' : 'refunding'
  return null
}

/** Reads Linq's view of an order, then delivers the USDC once it has really arrived. */
export async function refresh(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  const before = o.status
  const after = await advance(ctx, o)
  if (after.app_id && after.status !== before) await notifyApp(ctx, after).catch((e) => ctx.log.warn({ order: after.id, err: (e as Error).message }, 'app webhook enqueue failed'))
  return after
}

async function advance(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  if (FINAL.has(o.status)) return o
  if (['awaiting_payment', 'processing', 'refunding'].includes(o.status) && o.linq_order_id) {
    const s = await linq<{ status?: string }>(ctx, `/b2b/onramp/status?customerRef=${encodeURIComponent(o.customer_ref)}&orderId=${encodeURIComponent(o.linq_order_id)}`)
    const to = s.status ? next(s.status) : null
    if (s.status && (to || s.status !== o.linq_status)) {
      const { rows } = await ctx.db.query(
        `update onramp_orders set status = coalesce($2, status), linq_status = $3, updated_at = now() where id = $1 and status in ('awaiting_payment', 'processing', 'refunding') returning *`,
        [o.id, to, s.status],
      )
      o = rows[0] ?? o
    }
    // Linq never confirmed a payment and the window has long passed.
    if (o.status === 'awaiting_payment' && new Date(o.expires_at).getTime() + 30 * 60_000 < Date.now()) {
      const { rows } = await ctx.db.query(`update onramp_orders set status = 'expired', updated_at = now() where id = $1 and status = 'awaiting_payment' returning *`, [o.id])
      o = rows[0] ?? o
    }
  }
  if (o.status === 'received') return deliver(ctx, o)
  return o
}

/** Finds Linq's USDC payment for this order at the paymaster, claims it, and forwards it to the account. */
async function deliver(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)
  if (!n || o.delivered_tx) return o
  if (!o.received_tx) {
    const r = await ctx.fetch(`${HORIZON[n.name]}/accounts/${n.paymaster.publicKey()}/payments?order=desc&limit=200`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
    if (!r?.ok) return o
    const j = (await r.json().catch(() => null)) as { _embedded?: { records?: Record<string, any>[] } } | null
    const want = toUnits(o.amount_usdc)
    const since = new Date(o.created_at).getTime() - 60_000
    // Payments already claimed by another onramp order, or refunds of a cash-out, are never matched.
    const claimed = new Set<string>(
      (await ctx.db.query(`select received_tx as tx from onramp_orders where received_tx is not null union select refund_from_tx from cashout_orders where refund_from_tx is not null`)).rows.map((x) => x.tx),
    )
    const cashoutDeposits = new Set<string>((await ctx.db.query(`select pay_to from cashout_orders where created_at > now() - interval '30 days'`)).rows.map((x) => x.pay_to))
    const hit = (j?._embedded?.records ?? [])
      .filter(
        (p) =>
          p.type === 'payment' &&
          p.to === n.paymaster.publicKey() &&
          p.asset_code === 'USDC' &&
          p.asset_issuer === n.usdcIssuer &&
          p.transaction_successful !== false &&
          !claimed.has(p.transaction_hash) &&
          !cashoutDeposits.has(p.from) &&
          Date.parse(p.created_at) >= since &&
          toUnits(String(p.amount)) === want,
      )
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0]
    if (!hit) return o
    const { rows } = await ctx.db
      .query(`update onramp_orders set received_tx = $2, updated_at = now() where id = $1 and received_tx is null returning *`, [o.id, hit.transaction_hash])
      .catch(() => ({ rows: [] as Record<string, any>[] })) // another order claimed it first (unique)
    if (!rows[0]) return o
    o = rows[0]
  }
  // Claim the delivery first so two workers can never pay it twice.
  const { rows } = await ctx.db.query(`update onramp_orders set delivered_tx = 'sending', updated_at = now() where id = $1 and status = 'received' and delivered_tx is null returning *`, [o.id])
  if (!rows[0]) return o
  try {
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, o.address, toUnits(o.deliver_usdc))
    const done = await ctx.db.query(`update onramp_orders set status = 'delivered', delivered_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    return done.rows[0]
  } catch (e) {
    // Leave it claimed: a payment that may have gone through must be checked by a person, not retried.
    const done = await ctx.db.query(`update onramp_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, `delivery to the account failed: ${(e as Error).message.slice(0, 200)}`])
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'onramp delivery failed')
    return done.rows[0]
  }
}

/** Follows open orders (worker). */
export async function onrampTick(ctx: Ctx) {
  if (onrampOff(ctx)) return
  const { rows } = await ctx.db.query(
    `select * from onramp_orders where status in ('awaiting_payment', 'processing', 'refunding') or (status = 'received' and (delivered_tx is null)) order by updated_at limit 20`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'onramp refresh failed'))
}

/** For the Linq webhook: the onramp order with this Linq order ID, refreshed. True when found. */
export async function onrampWebhook(ctx: Ctx, linqOrderId: string) {
  const { rows } = await ctx.db.query('select * from onramp_orders where linq_order_id = $1', [linqOrderId])
  if (!rows[0]) return false
  if (!onrampOff(ctx)) await refresh(ctx, rows[0]).catch((e) => ctx.log.warn({ order: rows[0].id, err: (e as Error).message }, 'onramp webhook refresh failed'))
  return true
}

/**
 * Provisions a Linq customer and verifies the NIN (once). Provisioning is idempotent and reports
 * whether Linq already verified this customer, so a lost answer on an earlier try is recovered.
 */
export async function verifyCustomer(ctx: Ctx, ref: string, p: { firstName: string; lastName: string; email: string; phone: string }, nin: string) {
  const provision = () => linq<{ verified?: boolean }>(ctx, '/b2b/customers', { method: 'POST', body: { customerRef: ref, firstName: p.firstName, lastName: p.lastName, email: p.email, phone: p.phone } })
  if ((await provision()).verified) return
  const k = await linq<{ verified?: boolean; status?: string }>(ctx, '/b2b/customers/kyc', { method: 'POST', body: { customerRef: ref, nin } }).catch(async (e: ApiError) => {
    if (!/already been used|already used|already verified/i.test(e.message)) throw e
    // An earlier attempt may have verified this very customer at Linq while its answer was lost
    // (Linq's host sleeps; a first call can time out). If so, that NIN is this customer's.
    if ((await provision()).verified) return { verified: true }
    throw new ApiError(409, 'nin_in_use', 'This NIN is already verified with Linq, our naira provider, for another account: an earlier Klyro wallet or another app that uses Linq. Sign in with that Klyro wallet, or ask Linq support to release the NIN, then try again.')
  })
  if (!k.verified) throw new ApiError(422, 'nin_not_verified', 'Linq could not verify that NIN against the name given. Check both and try again.')
}

/**
 * Opens a naira purchase: Linq shows a bank account to pay, delivers USDC to the paymaster, and
 * Klyro forwards it (less its fee) to `deliverTo` once it has arrived. For a Connect app's order,
 * appId, metadata and the app's idempotency key ride along.
 */
export async function openOrder(ctx: Ctx, o: { linqRef: string; amountNgn: number; deliverTo: string; appId?: string; appCustomerRef?: string; metadata?: unknown; idempotencyKey?: string }) {
  const n = stellarNet(ctx)!
  const rate = await onrampRate(ctx)
  // Whole cents of USDC that the naira buys at this rate (rounded down: never promise more).
  const usdc = toUnits((Math.floor((o.amountNgn / rate) * 100) / 100).toFixed(2))
  if (usdc <= 0n) throw bad('That amount is too small.')
  const fee = feeUnits(ctx, usdc)
  const id = `onr_${randomToken(8)}`
  // Not retried: the onramp endpoint takes no idempotency key, so a retry could open a second order.
  const l = await linq<{ orderId?: string; accountNumber?: string; bankName?: string; accountName?: string; amountNgn?: number; amountStableCoin?: number; fee?: number; expiresAt?: string; status?: string }>(ctx, '/b2b/onramp', {
    method: 'POST',
    body: { customerRef: o.linqRef, amountStableCoin: Number(fromUnits(usdc)), currency: 'NGN', walletAddress: n.paymaster.publicKey(), rate, coin: { stellar: true } },
  })
  if (!l.orderId || !l.accountNumber || !l.bankName || typeof l.amountNgn !== 'number' || (typeof l.amountStableCoin === 'number' && toUnits(dec(l.amountStableCoin, 7)) !== usdc))
    throw unavailable('The naira provider answered with an order Klyro cannot use.', 'onramp_unavailable')
  const expires = l.expiresAt && !Number.isNaN(Date.parse(l.expiresAt)) ? new Date(l.expiresAt) : new Date(Date.now() + 30 * 60_000)
  const { rows } = await ctx.db.query(
    `insert into onramp_orders (id, address, network, customer_ref, linq_order_id, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, linq_fee_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, linq_status, app_id, metadata, idempotency_key, app_customer_ref)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning *`,
    [id, o.deliverTo, n.name, o.linqRef, l.orderId, fromUnits(usdc), fromUnits(fee), fromUnits(usdc - fee), dec(l.amountNgn, 2), typeof l.fee === 'number' ? dec(l.fee, 2) : null, dec(rate, 2), l.bankName, l.accountNumber, l.accountName ?? 'Linq', expires, l.status ?? null, o.appId ?? null, o.metadata === undefined ? null : JSON.stringify(o.metadata), o.idempotencyKey ?? null, o.appCustomerRef ?? null],
  )
  return rows[0]
}

/** Tells a Connect app its naira order changed (signed webhook, retried by the webhook worker). */
async function notifyApp(ctx: Ctx, o: Record<string, any>) {
  const { rows } = await ctx.db.query('select webhook_url, webhook_secret from dev_apps where id = $1 and revoked_at is null', [o.app_id])
  const app = rows[0]
  if (!app?.webhook_url) return
  const { enqueueWebhook } = await import('./webhooks')
  await enqueueWebhook(ctx, app.webhook_url, app.webhook_secret, `naira.order.${o.status}`, { ...appOrder(o) })
}

/** An order as a Connect app sees it. */
export function appOrder(o: Record<string, any>) {
  const { payTo, ...rest } = publicOrder(o)
  return { ...rest, customerRef: o.app_customer_ref ?? null, settleTo: o.address, payTo, metadata: o.metadata ?? null }
}

/** Linq's NGN per USD for an onramp (Paycrest's USDC rate plus Linq's markup). */
export async function onrampRate(ctx: Ctx) {
  const r = await linq<unknown>(ctx, '/onramprate', { auth: false })
  const v = typeof r === 'number' ? r : typeof r === 'object' && r && typeof (r as { rate?: unknown }).rate === 'number' ? (r as { rate: number }).rate : NaN
  if (!Number.isFinite(v) || v < 100 || v > 100_000) throw unavailable('The naira rate is not available right now.', 'onramp_unavailable')
  return v
}

export function onrampRoutes(ctx: Ctx, requireStellar: MiddlewareHandler, record: (address: string, title: string, detail: unknown) => Promise<void>) {
  const r = new Router<{ Variables: { stellarAddress: string; ipHash: string } }>()
  const on = () => {
    const why = onrampOff(ctx)
    if (why) throw unavailable(why, 'onramp_off')
  }

  r.get('/onramp/options', async (c) => {
    const why = onrampOff(ctx)
    if (why) return c.json({ enabled: false, reason: why, rate: null, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_MAX_NGN })
    const rate = await onrampRate(ctx).catch(() => null)
    return c.json({ enabled: true, rate, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_MAX_NGN })
  })

  r.get('/accounts/:address/onramp/customer', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select first_name, last_name, email, phone, verified_at from linq_customers where address = $1', [c.get('stellarAddress')])
    const x = rows[0]
    return c.json({ customer: x ? { firstName: x.first_name, lastName: x.last_name, email: x.email, phone: x.phone, verified: !!x.verified_at } : null })
  })

  r.post('/accounts/:address/onramp/customer', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    on()
    await rateLimit(ctx.redis, `onramp:kyc:${address}`, 5, 3600)
    const i = await body(
      c,
      z.object({
        firstName: z.string().trim().min(1).max(60),
        lastName: z.string().trim().min(1).max(60),
        email: z.string().trim().email().max(120),
        phone: z.string().trim().regex(/^(\+?234|0)[789][01]\d{8}$/, 'Use a Nigerian phone number, e.g. 08012345678.'),
        nin: z.string().regex(/^\d{11}$/, 'A NIN is 11 digits.'),
      }),
    )
    const ref = customerRef(address)
    await ctx.db.query(
      `insert into linq_customers (address, customer_ref, first_name, last_name, email, phone) values ($1,$2,$3,$4,$5,$6)
       on conflict (address) do update set first_name = $3, last_name = $4, email = $5, phone = $6, updated_at = now()`,
      [address, ref, i.firstName, i.lastName, i.email, i.phone],
    )
    await verifyCustomer(ctx, ref, i, i.nin)
    await ctx.db.query('update linq_customers set verified_at = now(), updated_at = now() where address = $1', [address])
    await record(address, 'NIN verified for buying with naira', {})
    return c.json({ verified: true })
  })

  r.post('/accounts/:address/onramp', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    on()
    const n = stellarNet(ctx)!
    await rateLimit(ctx.redis, `onramp:q:${address}`, 10, 3600)
    const i = await body(c, z.object({ amountNgn: z.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_MAX_NGN) }))
    const cust = (await ctx.db.query('select customer_ref, verified_at from linq_customers where address = $1', [address])).rows[0]
    if (!cust?.verified_at) throw new ApiError(400, 'customer_not_verified', 'Verify your NIN before buying with naira.')
    void n
    const row = await openOrder(ctx, { linqRef: cust.customer_ref, amountNgn: i.amountNgn, deliverTo: address })
    await record(address, `Buying ${row.deliver_usdc} USDC with ₦${row.amount_ngn}`, { orderId: row.id })
    return c.json({ order: publicOrder(row) }, 201)
  })

  r.get('/accounts/:address/onramp', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from onramp_orders where address = $1 and app_id is null order by created_at desc limit 50', [c.get('stellarAddress')])
    return c.json({ items: rows.map(publicOrder) })
  })

  r.get('/accounts/:address/onramp/:id', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from onramp_orders where id = $1 and address = $2 and app_id is null', [c.req.param('id'), c.get('stellarAddress')])
    if (!rows[0]) throw notFound()
    const o = onrampOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return c.json({ order: publicOrder(o) })
  })

  return r
}
