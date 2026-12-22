/**
 * Renting a premium Klyro ID (service/ids/names.ts says which names are premium; the rest are free and go through
 * service/ids/registry.ts). An order pays for 1 to 3 years (kept as 12, 24 or 36 months) to Klyro through a payment
 * request, and the name is granted when that payment confirms on-chain, or the money goes back. Renewing adds the
 * months paid for. A name that runs out stays with its wallet for a 7-day grace period (still payable, renewable only
 * by that wallet), then anyone may rent it.
 */
import { track } from './payouts'
import type { Ctx } from '../../configuration/context'
import { toUnits } from './actions'
import { refundToWallet } from './deposits'
import { stellarNet } from './net'
import { tierOf } from '../ids/names'
import { GRACE_DAYS, assign, blocked, live, lock, logName, tx } from '../ids/registry'

export { normalizeUsername } from '../ids/names'
export { GRACE_DAYS, live }

/** How many months one order may pay for: whole years. Orders and expiry still count in months. */
export const RENT_MONTHS = [12, 24, 36] as const
/** How long a name is held for a buyer while they pay. */
export const HOLD_MINUTES = 30

type Availability = { available: true; renew: boolean } | { available: false; reason: string }

/** Whether `address` may buy (or renew) `name` now. */
export async function availability(ctx: Ctx, name: string, address: string): Promise<Availability> {
  const mine = (await ctx.db.query('select 1 from stellar_usernames where name = $1 and address = $2', [name, address])).rowCount
  if (mine) return { available: true, renew: true }
  const reason = await blocked(ctx.db, name, address)
  return reason ? { available: false, reason } : { available: true, renew: false }
}

/** Called when a payment request is paid: grants or renews the name, or refunds if it was lost. */
export async function fulfilUsername(ctx: Ctx, requestId: string, payer: string) {
  const { rows } = await ctx.db.query(`update username_orders set status = 'granted', paid_by = $2, updated_at = now() where request_id = $1 and status = 'awaiting_payment' returning *`, [requestId, payer])
  const o = rows[0]
  if (!o) return null
  try {
    const expiresAt = await tx(ctx, async (db) => {
      await lock(db, o.address, o.name)
      const cur = (await db.query(`select tier from stellar_usernames where name = $1 and address = $2 for update`, [o.name, o.address])).rows[0]
      if (cur) {
        // Renewal: the months paid for, from the later of now and the current end.
        await db.query(`update stellar_usernames set expires_at = greatest(expires_at, now()) + make_interval(months => $2), updated_at = now() where name = $1`, [o.name, o.months])
        await logName(db, { address: o.address, name: o.name, action: 'renewed', detail: { months: o.months, order: o.id } })
      } else {
        const tier = tierOf(o.name)
        await assign(db, { address: o.address, name: o.name, tier, months: tier === 'standard' ? null : o.months, renewalUsdc: o.yearly_usdc, networks: o.networks ?? undefined, action: 'bought' })
      }
      return (await db.query('select expires_at from stellar_usernames where name = $1', [o.name])).rows[0].expires_at as Date | number
    })
    return { status: 'granted' as const, name: o.name as string, kind: o.kind as 'buy' | 'renew', months: o.months as number, expiresAt: expiresAt instanceof Date ? expiresAt : null }
  } catch (err) {
    return refundUsername(ctx, o, (err as Error).message)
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

