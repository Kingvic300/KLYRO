/**
 * Schedules for Connect apps: the app proposes a payment that repeats, the person approves it once in the Klyro popup, and Klyro
 * sends it on time. Approving creates a session key on their account that the contract holds to one recipient, one total and
 * 30 days, and an ordinary recurring payment (stellar/recurring.ts), which they can stop in Klyro at any time.
 *
 *   awaiting_approval → active → completed      every payment was made, or the 30 days ended
 *                     → cancelled               by the app, or by the person
 *                     → expired                 nobody approved it in time
 */
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { ApiError, bad, notFound } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { amount as amountField, fromUnits, stellarAddress, toUnits } from '../stellar/actions'
import type { DevApp } from './connect'
import { tellApp } from './notify'

type Row = Record<string, any>

/** The contract ends every session key after 30 days; the last payment is due a day before, so a late or retried one still fits. */
const MAX_SECS = 29 * 86_400

export const scheduleField = z.object({
  to: stellarAddress,
  asset: z.enum(['XLM', 'USDC']),
  amount: amountField,
  everySecs: z.number().int().min(3600).max(29 * 86_400),
  payments: z.number().int().min(1).max(720),
  label: z.string().trim().min(1).max(60),
})
export type ScheduleAsk = z.infer<typeof scheduleField> & { idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }

const totalOf = (o: Row) => fromUnits(toUnits(o.amount) * BigInt(o.payments))
const statusOf = (o: Row) => (o.status === 'awaiting_approval' && new Date(o.approve_by) < new Date() ? 'expired' : (o.status as string))

export function publicSchedule(o: Row) {
  return {
    id: o.id as string,
    status: statusOf(o),
    to: o.to_address as string,
    asset: o.asset as string,
    amount: o.amount as string,
    everySecs: o.every_secs as number,
    payments: o.payments as number,
    total: totalOf(o),
    label: o.label as string,
    /** The Klyro account that approved it. */
    from: (o.address as string | null) ?? null,
    paid: o.runs as number,
    lastTx: (o.last_tx as string | null) ?? null,
    lastError: (o.last_error as string | null) ?? null,
    customerRef: (o.customer_ref as string | null) ?? null,
    metadata: o.metadata ?? null,
    approveBy: new Date(o.approve_by).toISOString(),
    createdAt: new Date(o.created_at).toISOString(),
  }
}

export async function openSchedule(ctx: Ctx, app: DevApp, i: ScheduleAsk) {
  const prior = async () => (await ctx.db.query('select * from app_schedules where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0] as Row | undefined
  const before = await prior()
  if (before) return { schedule: publicSchedule(before), replayed: true }
  if (toUnits(i.amount) <= 0n) throw bad('amount must be more than 0.')
  if ((i.payments - 1) * i.everySecs > MAX_SECS) throw new ApiError(400, 'schedule_too_long', 'A schedule lasts at most 29 days from its first payment to its last. Ask for fewer payments, and propose a new schedule after.')
  const { rows } = await ctx.db.query(
    `insert into app_schedules (id, app_id, customer_ref, idempotency_key, metadata, to_address, asset, amount, every_secs, payments, label, approve_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + interval '1 day') on conflict (app_id, idempotency_key) do nothing returning *`,
    [`sch_${randomToken(12)}`, app.id, i.customerRef ?? null, i.idempotencyKey, i.metadata ? JSON.stringify(i.metadata) : null, i.to, i.asset, i.amount, i.everySecs, i.payments, i.label],
  )
  return rows[0] ? { schedule: publicSchedule(rows[0]), replayed: false } : { schedule: publicSchedule((await prior())!), replayed: true }
}

const mine = async (ctx: Ctx, app: DevApp, id: string) => {
  const o = (await ctx.db.query('select * from app_schedules where id = $1 and app_id = $2', [id, app.id])).rows[0] as Row | undefined
  if (!o) throw notFound('No such schedule for this app.')
  return o
}
export const getSchedule = async (ctx: Ctx, app: DevApp, id: string) => publicSchedule(await mine(ctx, app, id))

export async function listSchedules(ctx: Ctx, app: DevApp, customerRef?: string) {
  const { rows } = await ctx.db.query('select * from app_schedules where app_id = $1 and ($2::text is null or customer_ref = $2) order by created_at desc limit 100', [app.id, customerRef ?? null])
  return rows.map(publicSchedule)
}

/** What the popup shows before the person approves. Public to whoever has the id; carries nothing about the customer. */
export async function scheduleTerms(ctx: Ctx, appId: string, id: string) {
  const o = (await ctx.db.query('select * from app_schedules where id = $1 and app_id = $2', [id, appId])).rows[0]
  if (!o) throw notFound('No such schedule.')
  const p = publicSchedule(o)
  return { id: p.id, status: p.status, to: p.to, asset: p.asset, amount: p.amount, everySecs: p.everySecs, payments: p.payments, total: p.total, label: p.label, runFeeUsdc: String(ctx.cfg.RUN_FEE_USDC) }
}

/** Moves a schedule on and tells the app, together. Nothing happens if it already left `from`. */
async function move(ctx: Ctx, id: string, from: string[], to: string, event: string, set: { address?: string; recurringId?: string } = {}) {
  return tx(ctx.db, async (c) => {
    const { rows } = await c.query(
      `update app_schedules set status = $3, address = coalesce($4, address), recurring_id = coalesce($5, recurring_id), updated_at = now() where id = $1 and status = any($2) returning *`,
      [id, from, to, set.address ?? null, set.recurringId ?? null],
    )
    if (rows[0]) await tellApp(ctx, c, rows[0].app_id, event, publicSchedule(rows[0]))
    return rows[0] as Row | undefined
  })
}

/**
 * The person's wallet is setting up the recurring payment for a schedule: it must be exactly what the app proposed and what the
 * popup showed. Claimed here, before the payment exists, so one schedule can only be approved once.
 */
export async function approveSchedule(ctx: Ctx, id: string, recurringId: string, by: string, got: { to: string; asset: string; amount: string; everySecs: number }) {
  const o = (await ctx.db.query('select * from app_schedules where id = $1', [id])).rows[0]
  if (!o) throw notFound('No such schedule.')
  if (statusOf(o) !== 'awaiting_approval') throw new ApiError(409, 'schedule_closed', `This schedule is ${statusOf(o)}.`)
  if (got.to !== o.to_address || got.asset !== o.asset || toUnits(got.amount) !== toUnits(o.amount) || got.everySecs !== o.every_secs) throw bad('This is not the schedule that was proposed.', 'schedule_mismatch')
  if (!(await move(ctx, id, ['awaiting_approval'], 'active', 'schedule.approved', { address: by, recurringId }))) throw new ApiError(409, 'schedule_closed', 'This schedule was already approved or cancelled.')
}

const stop = (ctx: Ctx, recurringId: string, why: string) => ctx.db.query(`update stellar_recurring set active = false, session_secret_enc = '', last_error = coalesce(last_error, $2) where id = $1`, [recurringId, why])

export async function cancelSchedule(ctx: Ctx, app: DevApp, id: string) {
  const o = await mine(ctx, app, id)
  if (o.status === 'cancelled') return publicSchedule(o)
  const done = statusOf(o) === 'expired' ? undefined : await move(ctx, id, ['awaiting_approval', 'active'], 'cancelled', 'schedule.cancelled')
  if (!done) throw new ApiError(409, 'not_cancellable', 'This schedule has already ended.')
  if (done.recurring_id) await stop(ctx, done.recurring_id, 'The app stopped this schedule.')
  return publicSchedule(done)
}

/** One payment of a schedule went out, or was refused (called by the recurring worker). The last one ends the schedule. */
export async function scheduleRan(ctx: Ctx, recurringId: string, r: { hash: string } | { error: string }) {
  const paid = 'hash' in r
  const o = await tx(ctx.db, async (c) => {
    const { rows } = await c.query(
      `update app_schedules set runs = runs + $2, last_tx = coalesce($3, last_tx), last_error = $4, updated_at = now() where recurring_id = $1 and status in ('active', 'cancelled') returning *`,
      [recurringId, paid ? 1 : 0, paid ? r.hash : null, paid ? null : r.error],
    )
    if (rows[0]) await tellApp(ctx, c, rows[0].app_id, paid ? 'schedule.paid' : 'schedule.failed', publicSchedule(rows[0]))
    return rows[0] as Row | undefined
  })
  if (!o || o.status !== 'active' || o.runs < o.payments) return
  await stop(ctx, recurringId, 'Every payment was made.')
  await move(ctx, o.id, ['active'], 'completed', 'schedule.completed')
}

/** Schedules nobody approved, that the person stopped in Klyro, or whose 30 days ended (worker). */
export async function schedulesTick(ctx: Ctx) {
  const { rows } = await ctx.db.query(
    `select s.id, s.status, r.id as recurring, r.ends_at <= now() as ended from app_schedules s left join stellar_recurring r on r.id = s.recurring_id
      where (s.status = 'awaiting_approval' and s.approve_by < now())
         or (s.status = 'active' and s.updated_at < now() - interval '1 minute' and (r.id is null or not r.active)) limit 50`,
  )
  for (const s of rows)
    await (s.status === 'awaiting_approval' ? move(ctx, s.id, ['awaiting_approval'], 'expired', 'schedule.expired') : s.ended ? move(ctx, s.id, ['active'], 'completed', 'schedule.completed') : move(ctx, s.id, ['active'], 'cancelled', 'schedule.cancelled')).catch(
      (e: Error) => ctx.log.warn({ schedule: s.id, err: e.message }, 'schedule update failed; will retry'),
    )
}
