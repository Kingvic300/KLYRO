import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { AppKeyInfo, Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'
import { audit } from '../data/audit'
import { createAppKey } from './sponsor/appkeys'

const LIMITS = { maxFeeLamports: 1_000_000, dailyTxPerUser: 1_000, dailyTxPerApp: 1_000_000, dailyLamportsPerApp: 100_000_000_000n }

export const policySchema = z.object({
  maxFeeLamports: z.number().int().min(5_000).max(LIMITS.maxFeeLamports).optional(),
  dailyTxPerUser: z.number().int().min(0).max(LIMITS.dailyTxPerUser).optional(),
  dailyTxPerApp: z.number().int().min(0).max(LIMITS.dailyTxPerApp).optional(),
  dailyLamportsPerApp: z.string().regex(/^\d{1,18}$/).refine((v) => BigInt(v) <= LIMITS.dailyLamportsPerApp, 'above the server ceiling').optional(),
  enabled: z.boolean().optional(),
})
export const keySchema = z.object({ scopes: z.array(z.enum(['relay', 'sponsor:read', 'sponsor:admin'])).min(1), label: z.string().max(60).optional(), expiresInDays: z.number().int().min(1).max(365).optional() })

/** Each app sees and changes only its own sponsor. */
@Injectable()
export class SponsorService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async usage(k: AppKeyInfo) {
    const id = k.sponsorId
    const db = this.ctx.db
    const days = await db.query(`select day::text, tx_count, lamports_reserved::text, lamports_spent::text from sponsor_daily where sponsor_id = $1 and day > (now() at time zone 'utc')::date - 7 order by day desc`, [id])
    const users = await db.query(`select count(distinct account_id)::int as accounts from sponsor_usage where sponsor_id = $1 and day = (now() at time zone 'utc')::date`, [id])
    const s = (await db.query('select name, max_fee_lamports::text, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app::text from sponsors where id = $1', [id])).rows[0]
    return { sponsor: s.name, today: days.rows[0] ?? null, last7Days: days.rows, activeAccountsToday: users.rows[0].accounts, caps: { maxFeeLamports: s.max_fee_lamports, dailyTxPerUser: s.daily_tx_per_user, dailyTxPerApp: s.daily_tx_per_app, dailyLamportsPerApp: s.daily_lamports_per_app } }
  }

  async policy(k: AppKeyInfo) {
    const s = (await this.ctx.db.query('select max_fee_lamports::text, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app::text, enabled from sponsors where id = $1', [k.sponsorId])).rows[0]
    return { maxFeeLamports: Number(s.max_fee_lamports), dailyTxPerUser: s.daily_tx_per_user, dailyTxPerApp: s.daily_tx_per_app, dailyLamportsPerApp: s.daily_lamports_per_app, enabled: s.enabled }
  }

  async setPolicy(k: AppKeyInfo, b: z.infer<typeof policySchema>) {
    await this.ctx.db.query(
      `update sponsors set max_fee_lamports = coalesce($2, max_fee_lamports), daily_tx_per_user = coalesce($3, daily_tx_per_user), daily_tx_per_app = coalesce($4, daily_tx_per_app),
              daily_lamports_per_app = coalesce($5::bigint, daily_lamports_per_app), enabled = coalesce($6, enabled) where id = $1`,
      [k.sponsorId, b.maxFeeLamports ?? null, b.dailyTxPerUser ?? null, b.dailyTxPerApp ?? null, b.dailyLamportsPerApp ?? null, b.enabled ?? null],
    )
    await audit(this.ctx.db, { actor: `appkey:${k.id}`, action: 'sponsor.policy_updated', target: `sponsor:${k.sponsorId}`, detail: b })
    return this.policy(k)
  }

  async keys(k: AppKeyInfo) {
    const { rows } = await this.ctx.db.query('select id, prefix, scopes, label, expires_at, revoked_at, last_used_at, created_at from app_keys where sponsor_id = $1 order by created_at desc', [k.sponsorId])
    return { keys: rows }
  }

  /** Rotation = create a new key, move clients to it, revoke the old one. The plaintext is shown once. */
  async createKey(k: AppKeyInfo, b: z.infer<typeof keySchema>) {
    const out = await createAppKey(this.ctx.db, k.sponsorId, [...new Set(b.scopes)], b.label, b.expiresInDays)
    await audit(this.ctx.db, { actor: `appkey:${k.id}`, action: 'appkey.created', target: out.id, detail: { scopes: out.scopes } })
    return out
  }

  async revokeKey(k: AppKeyInfo, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('No such key.')
    const r = await this.ctx.db.query('update app_keys set revoked_at = now() where id = $1 and sponsor_id = $2 and revoked_at is null returning id', [id, k.sponsorId])
    if (!r.rowCount) throw notFound('No such key.')
    await audit(this.ctx.db, { actor: `appkey:${k.id}`, action: 'appkey.revoked', target: id })
    return { ok: true }
  }
}
