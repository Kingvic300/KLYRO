/**
 * What goes wrong for a Connect app, told to its developer: payouts that keep expiring unpaid (an email, and the console),
 * and the calls Klyro refused, grouped. Also refuses to hand out a payout that expired, so nobody pays a dead address.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError } from '../../exception/errors'
import { mails } from '../email/messages'
import { developerOf } from '../stellar/webhooks'

/** This many in a row, with none paid between them, is a fault in the app more often than people changing their minds. */
const IN_A_ROW = 3
/** At most one email in this long for each app. */
const QUIET_SECS = 3 * 86_400

/** For a repeated idempotency key: a payout that closed unpaid is an error, not a deposit address that looks ready to pay. */
export function refuseExpired(o: { id: string; status: string }) {
  if (o.status !== 'expired') return
  throw new ApiError(409, 'payout_expired', `This idempotency key belongs to payout ${o.id}, which closed before it was paid. Do not pay its deposit address. To pay this person, open a new payout with a new idempotencyKey, and a new Idempotency-Key header if you send one.`, { payoutId: o.id })
}

/** The same for an answer kept by the Idempotency-Key header: it still says the payout is waiting for its deposit. */
export async function refuseExpiredAnswer(db: Ctx['db'], appId: string, path: string, answer: unknown) {
  if (!/\/naira\/payouts\/?$/.test(path)) return
  const id = (answer as { payout?: { id?: unknown } } | null)?.payout?.id
  if (typeof id !== 'string') return
  const o = (await db.query<{ id: string; status: string }>('select id, status from cashout_orders where id = $1 and app_id = $2', [id, appId])).rows[0]
  if (o) refuseExpired(o)
}

export interface Unpaid {
  app_id: string
  ids: string[]
  last_at: Date
}

/** Apps whose latest payouts all expired unpaid, within a week. One the app cancelled itself does not count. */
export async function unpaidPayouts(ctx: Ctx, appId?: string): Promise<Unpaid[]> {
  const { rows } = await ctx.db.query<Unpaid>(
    `with closed as (
       select app_id, id, status, created_at, deadline, row_number() over (partition by app_id order by created_at desc) as n
         from cashout_orders where app_id is not null and ($1::text is null or app_id = $1) and created_at > now() - interval '7 days'
          and status <> 'awaiting_deposit' and coalesce(error, '') not like 'Cancelled%')
     select app_id, array_agg(id order by created_at desc) as ids, max(deadline) as last_at from closed where n <= $2
      group by app_id having count(*) = $2 and bool_and(status = 'expired')`,
    [appId ?? null, IN_A_ROW],
  )
  return rows
}

/** Emails developers whose payouts keep expiring unpaid, with what to change (worker). Moves no money. */
export async function unpaidTick(ctx: Ctx) {
  if (!ctx.email) return
  for (const u of await unpaidPayouts(ctx)) {
    // An old run of them is not news.
    if (Date.now() - new Date(u.last_at).getTime() > 86_400_000) continue
    const key = `payouts:told:${u.app_id}`
    try {
      const dev = await developerOf(ctx, u.app_id)
      if (!dev?.email || !(await ctx.redis.set(key, '1', 'EX', QUIET_SECS, 'NX'))) continue
      await ctx.email.send({ to: dev.email, ...mails.payoutsUnpaid(ctx.cfg.APP_URL, { appId: u.app_id, app: dev.name, ids: u.ids }) }).catch(async (e) => {
        await ctx.redis.del(key)
        throw e
      })
    } catch (e) {
      ctx.log.warn({ app: u.app_id, err: (e as Error).message }, 'unpaid payouts email not sent')
    }
  }
}

/** Calls Klyro refused in the last 7 days, grouped by what went wrong, so one mistake in a loop is one line. */
export async function failedCalls(ctx: Ctx, appId?: string) {
  const { rows } = await ctx.db.query(
    `select meta->>'app' as app_id, method, regexp_replace(path, '/[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]{11,}', '/:id', 'g') as path, status, meta->>'code' as code, (array_agg(meta->>'reason' order by id desc))[1] as reason, count(*)::int as count, max(at) as last_at
       from server_logs where at > now() - interval '7 days' and status >= 400 and meta->>'app' is not null and ($1::text is null or meta->>'app' = $1)
      group by 1, 2, 3, 4, 5 order by max(at) desc limit $2`,
    [appId ?? null, appId ? 20 : 1000],
  )
  return rows as Record<string, any>[]
}

/** The console's Problems tab. */
export async function problemsOf(ctx: Ctx, appId: string) {
  const [[unpaid], failures] = await Promise.all([unpaidPayouts(ctx, appId), failedCalls(ctx, appId)])
  return {
    unpaidPayouts: unpaid ? { ids: unpaid.ids, lastAt: new Date(unpaid.last_at).toISOString() } : null,
    failures: failures.map((f) => ({ method: f.method as string, path: (f.path as string).replace('/v1/connect', ''), status: f.status as number, code: (f.code as string | null) ?? null, reason: (f.reason as string | null) ?? null, count: f.count as number, lastAt: new Date(f.last_at).toISOString() })),
  }
}
