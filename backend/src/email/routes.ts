import { Router } from '../http/router'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { body, limit, requireSession } from '../lib/http'
import { ApiError, bad, unavailable } from '../lib/errors'
import { issueCode, verifyCode } from './otp'
import { readOnchain } from '../accounts/registry'
import { audit } from '../lib/audit'
import { enqueue } from '../notify/notify'

const emailSchema = z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address')

/** /v1/auth/email/* and /v1/guardians/email. Session required: the address belongs to the signed-in account. */
export function emailRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  for (const path of ['/auth/email', '/auth/email/*', '/guardians/email', '/notifications/*']) r.use(path, requireSession(ctx))

  const current = async (accountId: number) => (await ctx.db.query('select address, verified_at, guardian_key_ref, guardian_pubkey from emails where account_id = $1', [accountId])).rows[0]
  /** The email guardian is "active" while its key is one of the account's on-chain guardians. */
  const guardianActive = async (c: { get: (k: 'session') => import('../context').SessionInfo }, pubkey?: string | null) => {
    if (!pubkey) return false
    const s = c.get('session')
    const o = await readOnchain(ctx.chains[s.network]!, s.address)
    return !!o?.guardians.includes(pubkey)
  }

  r.get('/auth/email', async (c) => {
    const e = await current(c.get('session').accountId)
    return c.json({ address: e?.address ?? null, verified: !!e?.verified_at, guardian: e?.guardian_pubkey ?? null, guardianActive: await guardianActive(c, e?.guardian_pubkey) })
  })

  r.post('/auth/email/start', limit(ctx, 'email-start', 10, 3600, 'account'), async (c) => {
    const b = await body(c, z.object({ email: emailSchema }))
    const s = c.get('session')
    const e = await current(s.accountId)
    // While an email guardian exists, its address is locked: a stolen session must not be able to
    // redirect guardian codes to an attacker's inbox.
    if (e?.guardian_key_ref && e.address !== b.email) throw new ApiError(409, 'email_locked', 'Remove the email guardian before changing this address.')
    await issueCode(ctx, { accountId: s.accountId, address: b.email, purpose: 'verify_email' })
    return c.json({ sent: true })
  })

  r.post('/auth/email/verify', limit(ctx, 'email-verify', 20, 3600, 'account'), async (c) => {
    const b = await body(c, z.object({ email: emailSchema, code: z.string().max(12) }))
    const s = c.get('session')
    const sentTo = await verifyCode(ctx, { accountId: s.accountId, purpose: 'verify_email', code: b.code })
    if (sentTo !== b.email) throw bad('That code was sent to a different address.', 'invalid_code')
    const e = await current(s.accountId)
    if (e?.guardian_key_ref && e.address !== sentTo) throw new ApiError(409, 'email_locked', 'Remove the email guardian before changing this address.')
    await ctx.db.query(
      `insert into emails (account_id, address, verified_at) values ($1,$2, now())
       on conflict (account_id) do update set address = excluded.address, verified_at = now(), updated_at = now()`,
      [s.accountId, sentTo],
    )
    await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'email.verified', network: s.network })
    await enqueue(ctx.db, { accountId: s.accountId, kind: 'email_verified', dedupeKey: `email_verified:${s.accountId}:${Date.now()}` })
    return c.json({ verified: true, address: sentTo })
  })

  r.delete('/auth/email', async (c) => {
    const s = c.get('session')
    const e = await current(s.accountId)
    if (e?.guardian_key_ref) throw new ApiError(409, 'email_locked', 'Remove the email guardian first.')
    await ctx.db.query('delete from emails where account_id = $1', [s.accountId])
    return c.json({ ok: true })
  })

  /** Creates this account's email-guardian key (in the key store). Adding it on-chain is a separate, passkey-signed set_recovery. */
  r.post('/guardians/email', limit(ctx, 'guardian-create', 5, 3600, 'account'), async (c) => {
    if (!ctx.guardians) throw unavailable('The email guardian is not configured on this deployment.', 'not_configured')
    const s = c.get('session')
    const e = await current(s.accountId)
    if (!e?.verified_at) throw bad('Verify an email address first.')
    if (e.guardian_pubkey) return c.json({ guardian: e.guardian_pubkey, keyStore: ctx.guardians.kind, active: await guardianActive(c, e.guardian_pubkey) })
    const k = await ctx.guardians.create(s.address)
    await ctx.db.query('update emails set guardian_key_ref = $2, guardian_pubkey = $3, updated_at = now() where account_id = $1 and guardian_key_ref is null', [s.accountId, k.ref, k.publicKey])
    await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'guardian.email_created', network: s.network, detail: { keyStore: ctx.guardians.kind } })
    const now = await current(s.accountId)
    return c.json({ guardian: now.guardian_pubkey, keyStore: ctx.guardians.kind, active: false, next: 'Add this address as a guardian with a passkey-signed set_recovery action.' }, 201)
  })

  r.delete('/guardians/email', async (c) => {
    const s = c.get('session')
    const e = await current(s.accountId)
    if (!e?.guardian_key_ref) return c.json({ ok: true })
    // Never leave a guardian on-chain whose key we have forgotten: remove it on-chain first.
    if (await guardianActive(c, e.guardian_pubkey)) throw new ApiError(409, 'guardian_active', 'Remove the email guardian on-chain (set_recovery) first.')
    await ctx.db.query('update emails set guardian_key_ref = null, guardian_pubkey = null, updated_at = now() where account_id = $1', [s.accountId])
    return c.json({ ok: true })
  })

  r.get('/notifications/preferences', async (c) => {
    const p = (await ctx.db.query('select email_alerts, push_alerts, daily_summary from notification_prefs where account_id = $1', [c.get('session').accountId])).rows[0]
    return c.json({ emailAlerts: p?.email_alerts ?? true, pushAlerts: p?.push_alerts ?? false, dailySummary: p?.daily_summary ?? false, pushProvider: null })
  })
  r.put('/notifications/preferences', async (c) => {
    const b = await body(c, z.object({ emailAlerts: z.boolean(), pushAlerts: z.boolean(), dailySummary: z.boolean() }))
    await ctx.db.query(
      `insert into notification_prefs (account_id, email_alerts, push_alerts, daily_summary) values ($1,$2,$3,$4)
       on conflict (account_id) do update set email_alerts = $2, push_alerts = $3, daily_summary = $4, updated_at = now()`,
      [c.get('session').accountId, b.emailAlerts, b.pushAlerts, b.dailySummary],
    )
    return c.json({ ...b, note: 'Recovery and signer alerts are always emailed to a verified address.' })
  })
  return r
}
