/**
 * Data export and deletion (PRD privacy). Export returns everything Klyro holds off-chain for the
 * account. Deletion removes contacts, email (when no email guardian is active), notification
 * preferences and sessions. Relay jobs, activity, audit and naira order records are kept for
 * reconciliation and legal retention; public blockchain history cannot be erased by anyone.
 */
import { Router } from './http/router'
import type { Ctx, Env } from './context'
import { limit, requireSession } from './lib/http'
import { ApiError } from './lib/errors'
import { readOnchain } from './accounts/registry'
import { audit } from './lib/audit'
import { tx } from './lib/db'

export function privacyRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  r.use('/account/*', requireSession(ctx))
  r.get('/account/export', limit(ctx, 'export', 10, 3600, 'account'), async (c) => {
    const s = c.get('session')
    const q = (sql: string) => ctx.db.query(sql, [s.accountId]).then((x) => x.rows)
    const data = {
      exportedAt: new Date().toISOString(),
      account: { address: s.address, vault: s.vault, network: s.network },
      signers: await q('select credential_id, public_key, kind, rp_id, added_at, removed_at from signers where account_id = $1'),
      contacts: await q('select id, name, chain, address, sol_name, note, created_at, updated_at, deleted_at from contacts where account_id = $1'),
      email: (await q('select address, verified_at, guardian_pubkey from emails where account_id = $1'))[0] ?? null,
      notificationPreferences: (await q('select email_alerts, push_alerts, daily_summary from notification_prefs where account_id = $1'))[0] ?? null,
      sessions: await q('select created_at, access_expires_at, refresh_expires_at, revoked_at, revoke_reason from sessions_auth where account_id = $1 order by created_at desc limit 200'),
      relayJobs: await q('select id, action_type, status, signature, fee_lamports, created_at from relay_jobs where account_id = $1 order by created_at desc'),
      activity: await q('select kind, signature, slot, block_time, detail from activity where account_id = $1 order by id desc'),
      recoveries: await q('select id, status, new_public_key, created_at from recovery_requests where account_id = $1'),
      naira: { customer: (await q('select customer_ref, nin_verified_at from ngn_customers where account_id = $1'))[0] ?? null, orders: await q('select our_ref, kind, status, amount_ngn, amount_usdc, created_at from ngn_orders where account_id = $1') },
    }
    c.header('Content-Disposition', 'attachment; filename="klyro-export.json"')
    return c.json(data)
  })
  r.delete('/account/data', limit(ctx, 'delete-data', 5, 3600, 'account'), async (c) => {
    if (c.req.query('confirm') !== 'delete') throw new ApiError(400, 'invalid_request', 'Pass ?confirm=delete.')
    const s = c.get('session')
    const e = (await ctx.db.query('select guardian_pubkey from emails where account_id = $1', [s.accountId])).rows[0]
    const onchain = e?.guardian_pubkey ? await readOnchain(ctx.chains[s.network]!, s.address) : null
    if (onchain?.guardians.includes(e.guardian_pubkey)) throw new ApiError(409, 'guardian_active', 'Your email guardian is still on-chain. Remove it with set_recovery first, so recovery is not left half-configured.')
    await tx(ctx.db, async (q) => {
      await q.query('delete from contacts where account_id = $1', [s.accountId])
      await q.query('delete from email_codes where account_id = $1', [s.accountId])
      await q.query('delete from emails where account_id = $1', [s.accountId])
      await q.query('delete from notification_prefs where account_id = $1', [s.accountId])
      await q.query(`update notifications set data = '{}', status = case when status in ('pending','failed') then 'skipped' else status end where account_id = $1`, [s.accountId])
      await q.query(`update sessions_auth set revoked_at = now(), revoke_reason = 'data_deleted' where account_id = $1 and revoked_at is null`, [s.accountId])
    })
    await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'privacy.deleted', network: s.network })
    return c.json({ deleted: ['contacts', 'email', 'notification preferences', 'sessions'], kept: ['relay jobs, activity and audit records (reconciliation)', 'naira order records (legal retention)', 'public blockchain history (cannot be erased)'] })
  })
  return r
}
