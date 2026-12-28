/** An app's webhook deliveries, as its developer sees them: what was sent, what failed and why, and sending one again. */
import type { Ctx } from '../../configuration/context'
import { notFound } from '../../exception/errors'

export async function listDeliveries(ctx: Ctx, appId: string, q: { failed?: boolean; before?: string; limit: number }) {
  const { rows } = await ctx.db.query(
    `select id::text, event, status, attempts, last_error, next_at, created_at, coalesce(payload->'data'->>'id', payload->'data'->>'requestId') as subject
       from webhook_deliveries where app_id = $1 and ($2::boolean is not true or (status <> 'delivered' and attempts > 0)) and ($3::bigint is null or id < $3::bigint) order by id desc limit $4`,
    [appId, q.failed ?? false, q.before ?? null, q.limit + 1],
  )
  const page = rows.slice(0, q.limit)
  return {
    items: page.map((d) => ({
      id: d.id as string,
      event: d.event as string,
      /** The order, payout or request it is about. */
      subject: (d.subject as string | null) ?? null,
      /** `waiting`: not tried yet, or it failed and Klyro will try again at `nextAt`. `failed`: Klyro gave up. */
      status: d.status === 'dead' ? 'failed' : d.status === 'pending' ? 'waiting' : 'delivered',
      attempts: d.attempts as number,
      error: (d.last_error as string | null) ?? null,
      nextAt: d.status === 'pending' ? new Date(d.next_at).toISOString() : null,
      createdAt: new Date(d.created_at).toISOString(),
    })),
    before: rows.length > q.limit ? (page[page.length - 1].id as string) : null,
  }
}

/** Sends undelivered webhooks again on the next worker pass: one, or every one Klyro gave up on. They carry the same delivery id. */
export async function sendAgain(ctx: Ctx, appId: string, id?: string) {
  const { rowCount } = await ctx.db.query(
    `update webhook_deliveries set status = 'pending', next_at = now() where app_id = $1 and case when $2::bigint is null then status = 'dead' else id = $2::bigint and status <> 'delivered' end`,
    [appId, id ?? null],
  )
  if (id && !rowCount) throw notFound('That webhook has already been delivered, or is not from this app.')
  return { ok: true, sent: rowCount ?? 0 }
}
