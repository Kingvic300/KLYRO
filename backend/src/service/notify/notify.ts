/**
 * Durable notifications. Rows are written in the same flow as the event (dedupe key makes
 * enqueueing idempotent) and delivered by a worker with retries and a dead-letter state.
 * Push has no configured provider: push rows are recorded as "skipped", never claimed as sent.
 */
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import type { Db, Tx } from '../../data/db'
import { randomToken, sha256 } from '../../utils/encoding'
import { metrics } from '../../utils/metrics'
import { EmailError } from '../../gateway/email'
import { mails } from '../email/messages'

export type NotificationKind =
  | 'recovery_started'
  | 'recovery_approved'
  | 'recovery_completed'
  | 'recovery_cancelled'
  | 'signer_added'
  | 'signer_removed'
  | 'limits_raised'
  | 'guardians_changed'
  | 'email_verified'

const MAX_ATTEMPTS = 6

export async function enqueue(db: Db | Tx, n: { accountId: number; kind: NotificationKind; dedupeKey: string; data?: Record<string, unknown> }) {
  const { rows } = await db.query<{ email_alerts: boolean; push_alerts: boolean }>('select email_alerts, push_alerts from notification_prefs where account_id = $1', [n.accountId])
  const prefs = rows[0] ?? { email_alerts: true, push_alerts: false }
  // Recovery alerts are safety-critical: always sent by email when an address is verified.
  const critical = n.kind.startsWith('recovery_') || n.kind.startsWith('signer_')
  if (prefs.email_alerts || critical) {
    await db.query(
      `insert into notifications (id, account_id, kind, channel, dedupe_key, data, status) values ($1,$2,$3,'email',$4,$5,'pending') on conflict (dedupe_key) do nothing`,
      [randomUUID(), n.accountId, n.kind, `email:${n.dedupeKey}`, JSON.stringify(n.data ?? {})],
    )
  }
  if (prefs.push_alerts) {
    await db.query(
      `insert into notifications (id, account_id, kind, channel, dedupe_key, data, status, last_error) values ($1,$2,$3,'push',$4,$5,'skipped','no push provider is configured') on conflict (dedupe_key) do nothing`,
      [randomUUID(), n.accountId, n.kind, `push:${n.dedupeKey}`, JSON.stringify(n.data ?? {})],
    )
  }
}

/** Creates an opaque cancel link token for a recovery request. Opening it authorizes nothing. */
export async function cancelLink(db: Db | Tx, appUrl: string, requestId: string, expiresAt: Date) {
  const token = randomToken(24)
  await db.query('insert into cancel_links (token_hash, request_id, expires_at) values ($1,$2,$3)', [Buffer.from(sha256(token)), requestId, expiresAt])
  // The token rides in the fragment, which browsers do not send to servers or put in Referer.
  return `${appUrl.replace(/\/$/, '')}/app/recovery#cancel=${token}`
}

export async function notifyTick(ctx: Ctx) {
  const { rows } = await ctx.db.query(
    `update notifications set attempts = attempts + 1, next_attempt_at = now() + interval '60 seconds'
      where id in (select id from notifications where status in ('pending','failed') and next_attempt_at <= now() and channel = 'email' order by next_attempt_at limit 25 for update skip locked)
      returning id, account_id, kind, data, attempts, created_at`,
  )
  for (const n of rows) {
    const to = (await ctx.db.query('select address from emails where account_id = $1 and verified_at is not null', [n.account_id])).rows[0]?.address
    if (!to || !ctx.email) {
      await ctx.db.query(`update notifications set status = 'skipped', last_error = $2 where id = $1`, [n.id, !to ? 'no verified email' : 'email provider not configured'])
      metrics.inc('notifications_total', { status: 'skipped' })
      continue
    }
    try {
      await ctx.email.send({ to, ...mails.notification(ctx.cfg.APP_URL, n.kind, n.data) })
      await ctx.db.query(`update notifications set status = 'sent', sent_at = now(), last_error = null where id = $1`, [n.id])
      metrics.inc('notifications_total', { status: 'sent' })
      metrics.gauge('notification_latency_seconds', (Date.now() - new Date(n.created_at).getTime()) / 1000, { kind: n.kind })
    } catch (e) {
      const retry = !(e instanceof EmailError) || e.retryable
      const dead = !retry || n.attempts >= MAX_ATTEMPTS
      await ctx.db.query(`update notifications set status = $2, last_error = $3, next_attempt_at = now() + make_interval(secs => $4) where id = $1`, [
        n.id,
        dead ? 'dead' : 'failed',
        (e as Error).message.slice(0, 200),
        Math.min(3600, 5 * 2 ** n.attempts),
      ])
      metrics.inc('notifications_total', { status: dead ? 'dead' : 'failed' })
    }
  }
  return rows.length
}
