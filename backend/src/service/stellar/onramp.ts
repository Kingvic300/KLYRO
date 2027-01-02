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
 * An order nobody paid expires, but a bank transfer can still land: Klyro keeps asking Linq for three
 * days, and at any time when Linq's webhook names the order, then delivers or records the refund.
 *
 * USDC on Sui is the exception: Linq pays it on Sui (../sui/buy-direct.ts).
 *
 * Mainnet only, every order moves real money. Off unless cash-out is on (LINQ_ENABLED=1, a key,
 * Stellar mainnet) and STELLAR_ONRAMP_ENABLED is not 0.
 */
import { tx } from '../../data/db'
import { shown } from '../../gateway/market'
import { track } from './payouts'
import { createHash } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { paymasterTransfer } from './core'
import { fromUnits, toUnits } from './actions'
import { stellarNet, tokens } from './net'
import { hash } from './kyc'
import { namesMatch } from './names'
import { HORIZON, cashoutOff, dec, linq } from './cashout'
import { orderKey, suiDirect } from '../sui/buy-direct'
import type { BuyDestination } from './buy'
import { notifyApp, settleTick } from '../connect/naira-settle'
import { screenBuyer } from '../aml/screen'

type Status = 'awaiting_payment' | 'processing' | 'received' | 'delivered' | 'failed' | 'expired' | 'refunding' | 'refunded'
const FINAL = new Set<Status>(['delivered', 'failed', 'expired', 'refunded'])

export function onrampOff(ctx: Ctx): string | null {
  const why = cashoutOff(ctx)
  if (why) return why.replace('Cash-out to a bank', 'Buying with naira')
  if (!ctx.cfg.STELLAR_ONRAMP_ENABLED) return 'Buying with naira is not enabled on this deployment.'
  return null
}

/** Klyro's reference for an account at Linq: stable, and reveals nothing about the address. */
export const customerRef = (address: string) => `kly_${createHash('sha256').update(address).digest('hex').slice(0, 24)}`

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
    deliveredTx: o.delivered_tx && !['sending', 'bridging'].includes(o.delivered_tx) ? o.delivered_tx : null,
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
  if (after.app_id && after.status !== before) await notifyApp(ctx, after, before).catch((e) => ctx.log.warn({ order: after.id, err: (e as Error).message }, 'app webhook enqueue failed'))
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
  if (o.settle_address) return (await import('../sui/buy-direct')).deliverSui(ctx, o)
  // Buying another token: the USDC goes into the bridge instead (buy.ts), once it has arrived.
  const bridged = o.dest_asset ? (await import('./buy')).bridgeOut : null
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
    if (!hit) {
      // Linq says it's done but no payment of exactly this amount came (a different amount was
      // transferred, say): flag it for staff instead of waiting quietly forever.
      if (!o.error && Date.now() - new Date(o.updated_at).getTime() > 2 * 3600_000) {
        const { rows } = await ctx.db.query(`update onramp_orders set error = $2 where id = $1 and error is null returning *`, [o.id, `Your naira was received, but the USDC has not reached Klyro yet. Klyro support is checking it by hand; your money is safe.`])
        return rows[0] ?? o
      }
      return o
    }
    const { rows } = await ctx.db
      .query(`update onramp_orders set received_tx = $2, updated_at = now() where id = $1 and received_tx is null returning *`, [o.id, hit.transaction_hash])
      .catch(() => ({ rows: [] as Record<string, any>[] })) // another order claimed it first (unique)
    if (!rows[0]) return o
    o = rows[0]
  }
  if (bridged) return bridged(ctx, n, o)
  const { redirectUnpayable, stellarPayee } = await import('../connect/naira-settle')
  if (o.app_id) o = await redirectUnpayable(ctx, o)
  // Claim the delivery first so two workers can never pay it twice.
  const claim = await tx(ctx.db, async (c) => {
    const { rows } = await c.query(`update onramp_orders set delivered_tx = 'sending', updated_at = now() where id = $1 and status = 'received' and delivered_tx is null returning *`, [o.id])
    // Paid to whoever the claimed row names, not an earlier copy of it.
    return rows[0] ? { to: stellarPayee(rows[0]), track: await track(ctx, `onramp:${o.id}`, c) } : null
  })
  if (!claim) return o
  try {
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, claim.to, toUnits(o.deliver_usdc), claim.track)
    const done = await ctx.db.query(`update onramp_orders set status = 'delivered', delivered_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    return done.rows[0]
  } catch (e) {
    // Leave it claimed: healTick asks the chain what happened, then finishes or retries it.
    const done = await ctx.db.query(`update onramp_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, `delivery to the account failed: ${(e as Error).message.slice(0, 200)}`])
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'onramp delivery failed')
    return done.rows[0]
  }
}

/**
 * An expired order whose naira may have arrived after all. Only Linq's own answer reopens it; from there it is delivered
 * (or its refund followed) like any other order, with the same one-payment-one-order rules.
 */
async function late(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  if (o.status !== 'expired' || !o.linq_order_id) return o
  // Noted before asking, so an order Linq cannot answer for waits its turn too.
  await ctx.db.query('update onramp_orders set late_checked_at = now() where id = $1', [o.id])
  const s = await linq<{ status?: string }>(ctx, `/b2b/onramp/status?customerRef=${encodeURIComponent(o.customer_ref)}&orderId=${encodeURIComponent(o.linq_order_id)}`)
  const to = s.status ? next(s.status) : null
  if (!to || to === 'failed' || to === 'expired') return o
  // The account was deleted meanwhile: its owner may not be able to reach it, so staff decide.
  if (!o.app_id && (to === 'processing' || to === 'received') && !(await ctx.db.query('select 1 from stellar_accounts where address = $1', [o.address])).rowCount) {
    const { rowCount } = await ctx.db.query(`update onramp_orders set error = $2, linq_status = $3, updated_at = now() where id = $1 and status = 'expired' and error is null`, [o.id, 'The naira arrived after this account was deleted. Nothing was sent; Klyro support is checking it by hand.', s.status])
    if (rowCount) ctx.log.error({ order: o.id }, 'onramp: paid after the account was deleted; refund it by hand')
    return o
  }
  const { rows } = await ctx.db.query(`update onramp_orders set status = $2, linq_status = $3, error = null, updated_at = now() where id = $1 and status = 'expired' returning *`, [o.id, to, s.status])
  if (!rows[0]) return o // another worker reopened it
  ctx.log.info({ order: o.id, status: to }, 'onramp: naira arrived after the order expired')
  const after = to === 'received' ? await deliver(ctx, rows[0]) : rows[0]
  if (after.app_id) await notifyApp(ctx, after, 'expired').catch((e) => ctx.log.warn({ order: after.id, err: (e as Error).message }, 'app webhook enqueue failed'))
  return after
}

/** Follows open orders, and expired ones a late transfer could still reach (worker). */
export async function onrampTick(ctx: Ctx) {
  await settleTick(ctx)
  if (onrampOff(ctx)) return
  const { rows } = await ctx.db.query(
    // Whoever waited longest since the last look goes first, so many unpaid orders can't hide a paid one.
    `update onramp_orders set late_checked_at = now() where id in (
       select id from onramp_orders where status in ('awaiting_payment', 'processing', 'refunding') or (status = 'received' and delivered_tx is null)
        order by late_checked_at nulls first, updated_at limit 20) returning *`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'onramp refresh failed'))
  // Every ten minutes for the first six hours, then hourly.
  const expired = await ctx.db.query(
    `select * from onramp_orders where status = 'expired' and linq_order_id is not null and error is null and expires_at > now() - interval '3 days'
        and (late_checked_at is null or late_checked_at < now() - case when expires_at > now() - interval '6 hours' then interval '10 minutes' else interval '1 hour' end)
      order by late_checked_at nulls first limit 5`,
  )
  for (const o of expired.rows) await late(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'onramp late check failed'))
}

/** Orders Linq has finished with, only waiting for their USDC: looked at often, since it asks Linq nothing. */
export async function arrivedTick(ctx: Ctx) {
  if (onrampOff(ctx)) return
  const { rows } = await ctx.db.query(`select * from onramp_orders where status = 'received' and delivered_tx is null and updated_at > now() - interval '30 minutes' order by updated_at limit 10`)
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'onramp delivery check failed'))
}

/** For the Linq webhook: the onramp order with this Linq order ID, refreshed. True when found. */
export async function onrampWebhook(ctx: Ctx, linqOrderId: string) {
  const { rows } = await ctx.db.query('select * from onramp_orders where linq_order_id = $1', [linqOrderId])
  if (!rows[0]) return false
  if (!onrampOff(ctx)) await (rows[0].status === 'expired' ? late : refresh)(ctx, rows[0]).catch((e) => ctx.log.warn({ order: rows[0].id, err: (e as Error).message }, 'onramp webhook refresh failed'))
  return true
}

type Person = { firstName: string; lastName: string; email: string; phone: string }
const notVerified = () => new ApiError(422, 'nin_not_verified', 'That NIN could not be verified against the name given. Check both and try again.')

/** Linq keeps one customer per email: this one belongs to `holder`. The reference is never shown to anyone. */
class EmailHeld extends Error {
  constructor(readonly holder: string | null) {
    super('email held')
  }
}

/** Creates the Linq customer, or finds it: idempotent, and says whether Linq already verified them. */
const provision = (ctx: Ctx, ref: string, p: Person) =>
  linq<{ verified?: boolean }>(ctx, '/b2b/customers', { method: 'POST', body: { customerRef: ref, firstName: p.firstName, lastName: p.lastName, email: p.email, phone: p.phone } }).catch((e: ApiError) => {
    if (!/email\b.*already (been )?(registered|used|in use)/i.test(e.message)) throw e
    throw new EmailHeld(/customerRef\W+([\w.:@-]+)/i.exec(e.message)?.[1] ?? null)
  })

/** Has Linq check the NIN for this customer. False when Linq had verified them before, so this NIN was not checked now. */
async function checkNin(ctx: Ctx, ref: string, p: Person, nin: string): Promise<boolean> {
  if ((await provision(ctx, ref, p)).verified) return false
  const k = await linq<{ verified?: boolean; status?: string }>(ctx, '/b2b/customers/kyc', { method: 'POST', body: { customerRef: ref, nin } }).catch(async (e: ApiError) => {
    if (!/already been used|already used|already verified/i.test(e.message)) throw e
    // Linq may have verified this very customer just now while its answer was lost
    // (its host sleeps; a first call can time out). If so, that NIN is this customer's.
    if ((await provision(ctx, ref, p)).verified) return { verified: true }
    throw new ApiError(409, 'nin_in_use', 'This NIN is already verified with our naira partner for another account: an earlier Klyro wallet or another app that uses Linq. Sign in with that Klyro wallet, or ask Klyro support to have the NIN released, then try again.')
  })
  if (!k.verified) throw notVerified()
  return true
}

/**
 * Verifies a person for naira and returns the Linq customer to use for them. One person is one Linq customer in every
 * Klyro wallet and Connect app: someone verified before is recognised by their NIN and name, and keeps that customer.
 * An email alone never links two people, since anyone can type one. `emailHeldBy` may say more when the email belongs
 * to the caller's own customer.
 */
export async function verifyPerson(ctx: Ctx, ref: string, p: Person, nin: string, emailHeldBy?: (linqRef: string) => Promise<string | null>): Promise<string> {
  const ninHash = hash(ctx, 'nin', nin)
  const name = `${p.firstName} ${p.lastName}`
  const known = (await ctx.db.query('select nin_hash, linq_ref, first_name, last_name from linq_identities where nin_hash = $1 or linq_ref = $2', [ninHash, ref])).rows
  const same = known.find((x) => x.nin_hash === ninHash)
  if (same) {
    if (same.linq_ref !== ref && !namesMatch(name, `${same.first_name} ${same.last_name}`)) throw notVerified()
    return same.linq_ref
  }
  // This customer was verified with another NIN.
  if (known.length) throw notVerified()
  const remember = (linqRef: string) =>
    ctx.db.query('insert into linq_identities (nin_hash, linq_ref, first_name, last_name) values ($1,$2,$3,$4) on conflict do nothing', [ninHash, linqRef, p.firstName, p.lastName])
  try {
    if (await checkNin(ctx, ref, p, nin)) await remember(ref)
    return ref
  } catch (e) {
    if (!(e instanceof EmailHeld)) throw e
    const holder = e.holder
    const rows = holder
      ? (
          await ctx.db.query(
            `select first_name, last_name, email, verified_at from linq_customers where customer_ref = $1
             union all select first_name, last_name, email, verified_at from connect_naira_customers where linq_ref = $1`,
            [holder],
          )
        ).rows
      : []
    // An earlier try with this email that never got verified, by the same name: finish that one. Linq checks the NIN now.
    if (holder && rows.length && rows.every((r) => !r.verified_at && r.email.toLowerCase() === p.email.toLowerCase() && namesMatch(name, `${r.first_name} ${r.last_name}`))) {
      const proven = await checkNin(ctx, holder, p, nin).catch((x) => {
        if (x instanceof EmailHeld) return false
        throw x
      })
      if (proven) return (await remember(holder), holder)
    }
    const own = holder && emailHeldBy ? await emailHeldBy(holder) : null
    throw new ApiError(409, 'email_in_use', own ?? 'This email is already registered with our naira partner, by another Klyro wallet or another app that uses Linq, and the NIN given does not show it is the same person. Check the NIN, or try again with another email of yours.')
  }
}

/**
 * Opens a naira purchase: Linq shows a bank account to pay, delivers USDC to the paymaster, and
 * Klyro forwards it (less its fee) to `deliverTo` once it has arrived, or on to `dest` when the buyer or
 * the app chose another network; `payee` is an address the app gave on Stellar. For a Connect app's order, appId, metadata and the app's idempotency key ride along.
 */
export async function openOrder(ctx: Ctx, o: { linqRef: string; amountNgn: number; deliverTo: string; appId?: string; appCustomerRef?: string; metadata?: unknown; idempotencyKey?: string; dest?: BuyDestination; payee?: string; settleChoice?: 'address' | 'app' }) {
  const n = stellarNet(ctx)!
  await screenBuyer(ctx, o.linqRef)
  const rate = await onrampRate(ctx)
  // Whole cents of USDC that the naira buys at this rate (rounded down: never promise more).
  const usdc = toUnits((Math.floor((o.amountNgn / rate) * 100) / 100).toFixed(2))
  if (usdc <= 0n) throw bad('That amount is too small.')
  const fee = feeUnits(ctx, usdc)
  const id = `onr_${randomToken(8)}`
  const d = o.dest
  const direct = d ? suiDirect(ctx, d, Number(fromUnits(usdc))) : null
  const settle = direct ? orderKey(direct, id).toSuiAddress() : null
  // Not retried: the onramp endpoint takes no idempotency key, so a retry could open a second order.
  const l = await linq<{ orderId?: string; accountNumber?: string; bankName?: string; accountName?: string; amountNgn?: number; amountStableCoin?: number; fee?: number; expiresAt?: string; status?: string }>(ctx, '/b2b/onramp', {
    method: 'POST',
    body: { customerRef: o.linqRef, amountStableCoin: Number(fromUnits(usdc)), currency: 'NGN', walletAddress: settle ?? n.paymaster.publicKey(), rate, coin: settle ? { sui: true } : { stellar: true } },
  })
  if (!l.orderId || !l.accountNumber || !l.bankName || typeof l.amountNgn !== 'number' || (typeof l.amountStableCoin === 'number' && toUnits(dec(l.amountStableCoin, 7)) !== usdc))
    throw unavailable('The naira provider answered with an order Klyro cannot use.', 'onramp_unavailable')
  const expires = l.expiresAt && !Number.isNaN(Date.parse(l.expiresAt)) ? new Date(l.expiresAt) : new Date(Date.now() + 30 * 60_000)
  const { rows } = await ctx.db.query(
    `insert into onramp_orders (id, address, network, customer_ref, linq_order_id, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, linq_fee_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, linq_status, app_id, metadata, idempotency_key, app_customer_ref,
       dest_asset, dest_chain, dest_symbol, dest_decimals, dest_token, dest_recipient, settle_address, settle_choice)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) returning *`,
    [id, o.deliverTo, n.name, o.linqRef, l.orderId, fromUnits(usdc), fromUnits(fee), fromUnits(usdc - fee), dec(l.amountNgn, 2), typeof l.fee === 'number' ? dec(l.fee, 2) : null, dec(rate, 2), l.bankName, l.accountNumber, l.accountName ?? 'Linq', expires, l.status ?? null, o.appId ?? null, o.metadata === undefined ? null : JSON.stringify(o.metadata), o.idempotencyKey ?? null, o.appCustomerRef ?? null,
      d?.assetId ?? null, d?.chain ?? (o.payee ? 'stellar' : null), d?.symbol ?? null, d?.decimals ?? null, d?.token ?? null, d?.recipient ?? o.payee ?? null, settle, o.settleChoice ?? null],
  )
  return rows[0]
}

/** The buy rate for a screen or a rate endpoint: answers at once, at most about 30 seconds old while the `rates` worker runs. Orders and quotes use `onrampRate`. */
export const onrampRateShown = (ctx: Ctx) => shown(ctx, 'linq:onramprate', 25, 900, () => onrampRate(ctx, { cached: true }))

/** Linq's NGN per USD for an onramp (Paycrest's USDC rate plus Linq's markup). */
/**
 * Linq's naira rate. For a preview (`cached`), a slow or failed lookup falls back to the last good
 * rate from the past 15 minutes; an order always prices at the live rate.
 */
export async function onrampRate(ctx: Ctx, { cached = false } = {}) {
  const KEY = 'onramp:rate'
  try {
    const r = await linq<unknown>(ctx, '/onramprate', { auth: false })
    const v = typeof r === 'number' ? r : typeof r === 'object' && r && typeof (r as { rate?: unknown }).rate === 'number' ? (r as { rate: number }).rate : NaN
    if (!Number.isFinite(v) || v < 100 || v > 100_000) throw unavailable('The naira rate is not available right now.', 'onramp_unavailable')
    await ctx.redis.set(KEY, String(v), 'EX', 900).catch(() => {})
    return v
  } catch (e) {
    if (!cached) throw e
    const last = Number(await ctx.redis.get(KEY).catch(() => null))
    if (last > 0) return last
    throw e
  }
}

