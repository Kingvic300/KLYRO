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
import { createHash } from 'node:crypto'
import { Hono, type MiddlewareHandler } from 'hono'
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

/** Linq's NGN per USD for an onramp (Paycrest's USDC rate plus Linq's markup). */
async function onrampRate(ctx: Ctx) {
  const r = await linq<unknown>(ctx, '/onramprate', { auth: false })
  const v = typeof r === 'number' ? r : typeof r === 'object' && r && typeof (r as { rate?: unknown }).rate === 'number' ? (r as { rate: number }).rate : NaN
  if (!Number.isFinite(v) || v < 100 || v > 100_000) throw unavailable('The naira rate is not available right now.', 'onramp_unavailable')
  return v
}

export function onrampRoutes(ctx: Ctx, requireStellar: MiddlewareHandler, record: (address: string, title: string, detail: unknown) => Promise<void>) {
  const r = new Hono<{ Variables: { stellarAddress: string; ipHash: string } }>()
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
    // Provisioning is idempotent and reports whether Linq already verified this customer.
    const provision = () => linq<{ verified?: boolean }>(ctx, '/b2b/customers', { method: 'POST', body: { customerRef: ref, firstName: i.firstName, lastName: i.lastName, email: i.email, phone: i.phone } })
    const cust = await provision()
    await ctx.db.query(
      `insert into linq_customers (address, customer_ref, first_name, last_name, email, phone) values ($1,$2,$3,$4,$5,$6)
       on conflict (address) do update set first_name = $3, last_name = $4, email = $5, phone = $6, updated_at = now()`,
      [address, ref, i.firstName, i.lastName, i.email, i.phone],
    )
    if (!cust.verified) {
      const k = await linq<{ verified?: boolean; status?: string }>(ctx, '/b2b/customers/kyc', { method: 'POST', body: { customerRef: ref, nin: i.nin } }).catch(async (e: ApiError) => {
        if (!/already been used|already used|already verified/i.test(e.message)) throw e
        // An earlier attempt may have verified this very customer at Linq while its answer was lost
        // (Linq's host sleeps; a first call can time out). If so, that NIN is this customer's.
        if ((await provision()).verified) return { verified: true }
        throw new ApiError(409, 'nin_in_use', 'This NIN is already verified with Linq, our naira provider, for another account: an earlier Klyro wallet or another app that uses Linq. Sign in with that Klyro wallet, or ask Linq support to release the NIN, then try again.')
      })
      if (!k.verified) throw new ApiError(422, 'nin_not_verified', 'Linq could not verify that NIN against your name. Check both and try again.')
    }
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
    const rate = await onrampRate(ctx)
    // Whole cents of USDC that the naira buys at this rate (rounded down: never promise more).
    const usdc = toUnits((Math.floor((i.amountNgn / rate) * 100) / 100).toFixed(2))
    if (usdc <= 0n) throw bad('That amount is too small.')
    const fee = feeUnits(ctx, usdc)
    const id = `onr_${randomToken(8)}`
    // Not retried: the onramp endpoint takes no idempotency key, so a retry could open a second order.
    const o = await linq<{ orderId?: string; accountNumber?: string; bankName?: string; accountName?: string; amountNgn?: number; amountStableCoin?: number; fee?: number; expiresAt?: string; status?: string }>(ctx, '/b2b/onramp', {
      method: 'POST',
      body: { customerRef: cust.customer_ref, amountStableCoin: Number(fromUnits(usdc)), currency: 'NGN', walletAddress: n.paymaster.publicKey(), rate, coin: { stellar: true } },
    })
    if (!o.orderId || !o.accountNumber || !o.bankName || typeof o.amountNgn !== 'number' || (typeof o.amountStableCoin === 'number' && toUnits(dec(o.amountStableCoin, 7)) !== usdc))
      throw unavailable('The naira provider answered with an order Klyro cannot use.', 'onramp_unavailable')
    const expires = o.expiresAt && !Number.isNaN(Date.parse(o.expiresAt)) ? new Date(o.expiresAt) : new Date(Date.now() + 30 * 60_000)
    const { rows } = await ctx.db.query(
      `insert into onramp_orders (id, address, network, customer_ref, linq_order_id, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, linq_fee_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, linq_status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,
      [id, address, n.name, cust.customer_ref, o.orderId, fromUnits(usdc), fromUnits(fee), fromUnits(usdc - fee), dec(o.amountNgn, 2), typeof o.fee === 'number' ? dec(o.fee, 2) : null, dec(rate, 2), o.bankName, o.accountNumber, o.accountName ?? 'Linq', expires, o.status ?? null],
    )
    await record(address, `Buying ${fromUnits(usdc - fee)} USDC with ₦${dec(o.amountNgn, 2)}`, { orderId: id })
    return c.json({ order: publicOrder(rows[0]) }, 201)
  })

  r.get('/accounts/:address/onramp', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from onramp_orders where address = $1 order by created_at desc limit 50', [c.get('stellarAddress')])
    return c.json({ items: rows.map(publicOrder) })
  })

  r.get('/accounts/:address/onramp/:id', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from onramp_orders where id = $1 and address = $2', [c.req.param('id'), c.get('stellarAddress')])
    if (!rows[0]) throw notFound()
    const o = onrampOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return c.json({ order: publicOrder(o) })
  })

  return r
}
