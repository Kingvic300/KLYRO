/**
 * Klyro usernames. Each Stellar wallet may hold one public name (3 to 20 letters, digits or _),
 * so it can be paid as @name. A name is rented by the year at USERNAME_YEARLY_USDC: an order pays
 * for 1 to 3 years (kept as 12, 24 or 36 months) to Klyro through a payment request, and the name is granted when that payment
 * confirms. Renewing adds the months paid for. A name that runs out stays with its wallet for a
 * 7-day grace period (still payable, renewable only by that wallet), then anyone may rent it.
 * Looking a name up is public, like an address.
 */
import { track } from './payouts'
import type { Ctx } from '../../configuration/context'
import { toUnits } from './actions'
import { refundToWallet } from './deposits'
import { stellarNet } from './net'

export const GRACE_DAYS = 7
/** How many months one order may pay for: whole years. Orders and expiry still count in months. */
export const RENT_MONTHS = [12, 24, 36] as const
/** How long a name is held for a buyer while they pay. */
export const HOLD_MINUTES = 30

/** Names that would let someone pose as Klyro or a role. */
const RESERVED = new Set([
  'klyro', 'admin', 'administrator', 'support', 'help', 'helpdesk', 'staff', 'team', 'official', 'security', 'billing',
  'payments', 'pay', 'wallet', 'root', 'system', 'mod', 'moderator', 'stellar', 'usdc', 'xlm', 'naira', 'bank', 'cbn', 'linq',
  'refund', 'refunds', 'verify', 'verified', 'kyc', 'null', 'undefined', 'me', 'you', 'everyone',
])

/** Lowercases and strips a leading @. Returns the name, or a reason it cannot be used. */
export function normalizeUsername(input: string): { ok: true; name: string } | { ok: false; reason: string } {
  const name = input.trim().replace(/^@/, '').toLowerCase()
  if (name.length < 3 || name.length > 20) return { ok: false, reason: 'Usernames are 3 to 20 characters.' }
  if (!/^[a-z0-9_]+$/.test(name)) return { ok: false, reason: 'Use only letters, digits and _.' }
  if (/^_|_$|__/.test(name)) return { ok: false, reason: 'An underscore cannot start or end a username, or appear twice in a row.' }
  if (RESERVED.has(name) || name.startsWith('klyro')) return { ok: false, reason: 'That username is reserved.' }
  return { ok: true, name }
}

/** SQL for "still belongs to its wallet": not past expiry plus the grace period. */
export const LIVE = `expires_at + interval '${GRACE_DAYS} days' > now()`

type Availability = { available: true; renew: boolean } | { available: false; reason: string }

/** Whether `address` may buy (or renew) `name` now. */
export async function availability(ctx: Ctx, name: string, address: string): Promise<Availability> {
  const owned = (await ctx.db.query(`select address from stellar_usernames where name = $1 and ${LIVE}`, [name])).rows[0]
  if (owned && owned.address !== address) return { available: false, reason: 'Someone already has that username.' }
  if (owned) return { available: true, renew: true }
  // Held for someone else who is paying for it right now.
  const held = await ctx.db.query(
    `select 1 from username_orders o join payment_requests p on p.id = o.request_id
     where o.name = $1 and o.address <> $2 and o.status = 'awaiting_payment' and p.status = 'open' and p.expires_at > now()`,
    [name, address],
  )
  if (held.rowCount) return { available: false, reason: 'Someone is buying that username right now. Try again in half an hour.' }
  return { available: true, renew: false }
}

/** Called when a payment request is paid: grants or renews the name, or refunds if it was lost. */
export async function fulfilUsername(ctx: Ctx, requestId: string, payer: string) {
  const { rows } = await ctx.db.query(`update username_orders set status = 'granted', paid_by = $2, updated_at = now() where request_id = $1 and status = 'awaiting_payment' returning *`, [requestId, payer])
  const o = rows[0]
  if (!o) return null
  const db = await ctx.db.connect()
  try {
    await db.query('begin')
    // Lock the name (and the wallet's current name) for this change.
    const cur = (await db.query(`select * from stellar_usernames where name = $1 for update`, [o.name])).rows[0]
    if (cur && cur.address !== o.address && new Date(cur.expires_at).getTime() + GRACE_DAYS * 86_400_000 > Date.now()) throw new Error('Someone else got that username first.')
    if (cur && cur.address === o.address) {
      // Renewal: the months paid for, from the later of now and the current end.
      await db.query(`update stellar_usernames set expires_at = greatest(expires_at, now()) + make_interval(months => $2), updated_at = now() where name = $1`, [o.name, o.months])
    } else {
      if (cur) await db.query('delete from stellar_usernames where name = $1', [o.name]) // lapsed past its grace period
      await db.query('delete from stellar_usernames where address = $1', [o.address]) // one name per wallet
      await db.query(`insert into stellar_usernames (name, address, expires_at) values ($1, $2, now() + make_interval(months => $3))`, [o.name, o.address, o.months])
    }
    await db.query('commit')
    const e = (await ctx.db.query('select expires_at from stellar_usernames where name = $1', [o.name])).rows[0]
    return { status: 'granted' as const, name: o.name as string, kind: o.kind as 'buy' | 'renew', months: o.months as number, expiresAt: e?.expires_at as Date }
  } catch (err) {
    await db.query('rollback').catch(() => {})
    return refundUsername(ctx, o, (err as Error).message)
  } finally {
    db.release()
  }
}

async function refundUsername(ctx: Ctx, o: Record<string, any>, error: string) {
  await ctx.db.query(`update username_orders set status = 'failed', error = $2, updated_at = now() where id = $1`, [o.id, error])
  const n = stellarNet(ctx)!
  try {
    const r = await refundToWallet(ctx, n, n.usdcSac, o.paid_by ?? o.address, toUnits(o.price_usdc), await track(ctx, `username-refund:${o.id}`))
    await ctx.db.query(`update username_orders set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1`, [o.id, r.hash])
    await ctx.db.query(`update payment_requests set status = 'refunded' where id = $1`, [o.request_id])
    return { status: 'refunded' as const, name: o.name as string, error }
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'username refund failed; needs manual refund')
    return { status: 'failed' as const, name: o.name as string, error }
  }
}

