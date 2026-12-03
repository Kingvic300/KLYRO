import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx, SessionInfo } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, unavailable } from '../exception/errors'
import { issueCode, verifyCode } from './email/otp'
import { readOnchain } from './accounts/registry'
import { audit } from '../data/audit'
import { enqueue } from './notify/notify'

const emailSchema = z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address')
export const startSchema = z.object({ email: emailSchema })
export const verifySchema = z.object({ email: emailSchema, code: z.string().max(12) })
export const prefsSchema = z.object({ emailAlerts: z.boolean(), pushAlerts: z.boolean(), dailySummary: z.boolean() })

/** A verified email address, the email guardian key, and notification preferences. */
@Injectable()
export class EmailService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private async current(accountId: number) {
    return (await this.ctx.db.query('select address, verified_at, guardian_key_ref, guardian_pubkey from emails where account_id = $1', [accountId])).rows[0]
  }

  /** The email guardian is "active" while its key is one of the account's on-chain guardians. */
  private async guardianActive(s: SessionInfo, pubkey?: string | null) {
    if (!pubkey) return false
    const o = await readOnchain(this.ctx.chains[s.network]!, s.address)
    return !!o?.guardians.includes(pubkey)
  }

  async get(s: SessionInfo) {
    const e = await this.current(s.accountId)
    return { address: e?.address ?? null, verified: !!e?.verified_at, guardian: e?.guardian_pubkey ?? null, guardianActive: await this.guardianActive(s, e?.guardian_pubkey) }
  }

  async start(s: SessionInfo, b: z.infer<typeof startSchema>) {
    const e = await this.current(s.accountId)
    // While an email guardian exists, its address is locked: a stolen session must not be able to
    // redirect guardian codes to an attacker's inbox.
    if (e?.guardian_key_ref && e.address !== b.email) throw new ApiError(409, 'email_locked', 'Remove the email guardian before changing this address.')
    await issueCode(this.ctx, { accountId: s.accountId, address: b.email, purpose: 'verify_email' })
    return { sent: true }
  }

  async verify(s: SessionInfo, b: z.infer<typeof verifySchema>) {
    const ctx = this.ctx
    const sentTo = await verifyCode(ctx, { accountId: s.accountId, purpose: 'verify_email', code: b.code })
    if (sentTo !== b.email) throw bad('That code was sent to a different address.', 'invalid_code')
    const e = await this.current(s.accountId)
    if (e?.guardian_key_ref && e.address !== sentTo) throw new ApiError(409, 'email_locked', 'Remove the email guardian before changing this address.')
    await ctx.db.query(
      `insert into emails (account_id, address, verified_at) values ($1,$2, now())
       on conflict (account_id) do update set address = excluded.address, verified_at = now(), updated_at = now()`,
      [s.accountId, sentTo],
    )
    await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'email.verified', network: s.network })
    await enqueue(ctx.db, { accountId: s.accountId, kind: 'email_verified', dedupeKey: `email_verified:${s.accountId}:${Date.now()}` })
    return { verified: true, address: sentTo }
  }

  async remove(s: SessionInfo) {
    const e = await this.current(s.accountId)
    if (e?.guardian_key_ref) throw new ApiError(409, 'email_locked', 'Remove the email guardian first.')
    await this.ctx.db.query('delete from emails where account_id = $1', [s.accountId])
    return { ok: true }
  }

  /** Creates this account's email-guardian key (in the key store): 201 when new. Adding it on-chain is a separate, passkey-signed set_recovery. */
  async createGuardian(s: SessionInfo) {
    const ctx = this.ctx
    if (!ctx.guardians) throw unavailable('The email guardian is not configured on this deployment.', 'not_configured')
    const e = await this.current(s.accountId)
    if (!e?.verified_at) throw bad('Verify an email address first.')
    if (e.guardian_pubkey) return { status: 200, body: { guardian: e.guardian_pubkey, keyStore: ctx.guardians.kind, active: await this.guardianActive(s, e.guardian_pubkey) } }
    const k = await ctx.guardians.create(s.address)
    await ctx.db.query('update emails set guardian_key_ref = $2, guardian_pubkey = $3, updated_at = now() where account_id = $1 and guardian_key_ref is null', [s.accountId, k.ref, k.publicKey])
    await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'guardian.email_created', network: s.network, detail: { keyStore: ctx.guardians.kind } })
    const now = await this.current(s.accountId)
    return { status: 201, body: { guardian: now.guardian_pubkey, keyStore: ctx.guardians.kind, active: false, next: 'Add this address as a guardian with a passkey-signed set_recovery action.' } }
  }

  async removeGuardian(s: SessionInfo) {
    const e = await this.current(s.accountId)
    if (!e?.guardian_key_ref) return { ok: true }
    // Never leave a guardian on-chain whose key we have forgotten: remove it on-chain first.
    if (await this.guardianActive(s, e.guardian_pubkey)) throw new ApiError(409, 'guardian_active', 'Remove the email guardian on-chain (set_recovery) first.')
    await this.ctx.db.query('update emails set guardian_key_ref = null, guardian_pubkey = null, updated_at = now() where account_id = $1', [s.accountId])
    return { ok: true }
  }

  async prefs(s: SessionInfo) {
    const p = (await this.ctx.db.query('select email_alerts, push_alerts, daily_summary from notification_prefs where account_id = $1', [s.accountId])).rows[0]
    return { emailAlerts: p?.email_alerts ?? true, pushAlerts: p?.push_alerts ?? false, dailySummary: p?.daily_summary ?? false, pushProvider: null }
  }

  async setPrefs(s: SessionInfo, b: z.infer<typeof prefsSchema>) {
    await this.ctx.db.query(
      `insert into notification_prefs (account_id, email_alerts, push_alerts, daily_summary) values ($1,$2,$3,$4)
       on conflict (account_id) do update set email_alerts = $2, push_alerts = $3, daily_summary = $4, updated_at = now()`,
      [s.accountId, b.emailAlerts, b.pushAlerts, b.dailySummary],
    )
    return { ...b, note: 'Recovery and signer alerts are always emailed to a verified address.' }
  }
}
