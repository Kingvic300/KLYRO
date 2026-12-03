/**
 * App credentials for SDK integrators. Format kk_<prefix>_<secret>; only SHA-256 is stored.
 * Scopes: relay (sponsor this app's users' fees), sponsor:read (usage), sponsor:admin (policy, keys).
 * A key identifies the paying app. It never stands in for a user's session or passkey signature.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AppKeyInfo, Ctx, Env } from '../context'
import { b64url, randomToken, sha256 } from '../lib/encoding'
import { ApiError, notFound, unauthorized } from '../lib/errors'
import { body, limit } from '../lib/http'
import { audit } from '../lib/audit'

export type Scope = 'relay' | 'sponsor:read' | 'sponsor:admin'

export async function createAppKey(db: Ctx['db'], sponsorId: number, scopes: Scope[], label?: string, expiresInDays?: number) {
  const prefix = b64url(sha256(randomUUID())).slice(0, 8).replace(/[-_]/g, 'x')
  const key = `kk_${prefix}_${randomToken(32)}`
  const id = randomUUID()
  await db.query(
    `insert into app_keys (id, sponsor_id, prefix, key_hash, scopes, label, expires_at) values ($1,$2,$3,$4,$5,$6, case when $7::int is null then null else now() + make_interval(days => $7::int) end)`,
    [id, sponsorId, prefix, Buffer.from(sha256(key)), scopes, label ?? null, expiresInDays ?? null],
  )
  return { id, key, prefix, scopes }
}

export async function lookupAppKey(ctx: Ctx, key: string): Promise<AppKeyInfo | null> {
  if (!/^kk_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/.test(key)) return null
  const { rows } = await ctx.db.query(
    `update app_keys set last_used_at = now() where key_hash = $1 and revoked_at is null and (expires_at is null or expires_at > now()) returning id, sponsor_id, scopes`,
    [Buffer.from(sha256(key))],
  )
  return rows[0] ? { id: rows[0].id, sponsorId: Number(rows[0].sponsor_id), scopes: rows[0].scopes } : null
}

/** Resolves X-Klyro-App-Key (if present). A bad key is an error, never a silent fallback to the default sponsor. */
export function appKey(ctx: Ctx, required?: Scope): MiddlewareHandler<Env> {
  return async (c, next) => {
    const h = c.req.header('x-klyro-app-key')
    let info: AppKeyInfo | null = null
    if (h) {
      info = await lookupAppKey(ctx, h)
      // Legacy sponsor.api_key_hash keys (Part 1) keep working for relay only.
      if (!info) {
        const legacy = (await ctx.db.query('select id from sponsors where api_key_hash = $1', [Buffer.from(sha256(h))])).rows[0]
        if (legacy) info = { id: 'legacy', sponsorId: Number(legacy.id), scopes: ['relay'] }
      }
      if (!info) throw new ApiError(401, 'unauthorized', 'Unknown, expired or revoked app key.')
    }
    if (required) {
      if (!info) throw new ApiError(401, 'unauthorized', 'This route needs an app key (X-Klyro-App-Key).')
      const ok = info.scopes.includes(required) || (required === 'sponsor:read' && info.scopes.includes('sponsor:admin'))
      if (!ok) throw new ApiError(403, 'unauthorized', `This app key lacks the ${required} scope.`)
    }
    c.set('appKey', info)
    await next()
  }
}

const LIMITS = { maxFeeLamports: 1_000_000, dailyTxPerUser: 1_000, dailyTxPerApp: 1_000_000, dailyLamportsPerApp: 100_000_000_000n }

/** /v1/sponsor: each app sees and changes only its own sponsor. */
export function sponsorRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  r.use('*', limit(ctx, 'sponsor-admin', 60, 60))
  const sid = (c: { get: (k: 'appKey') => AppKeyInfo | null }) => c.get('appKey')!.sponsorId

  r.get('/usage', appKey(ctx, 'sponsor:read'), async (c) => {
    const id = sid(c)
    const days = await ctx.db.query(`select day::text, tx_count, lamports_reserved::text, lamports_spent::text from sponsor_daily where sponsor_id = $1 and day > (now() at time zone 'utc')::date - 7 order by day desc`, [id])
    const users = await ctx.db.query(`select count(distinct account_id)::int as accounts from sponsor_usage where sponsor_id = $1 and day = (now() at time zone 'utc')::date`, [id])
    const s = (await ctx.db.query('select name, max_fee_lamports::text, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app::text from sponsors where id = $1', [id])).rows[0]
    return c.json({ sponsor: s.name, today: days.rows[0] ?? null, last7Days: days.rows, activeAccountsToday: users.rows[0].accounts, caps: { maxFeeLamports: s.max_fee_lamports, dailyTxPerUser: s.daily_tx_per_user, dailyTxPerApp: s.daily_tx_per_app, dailyLamportsPerApp: s.daily_lamports_per_app } })
  })

  r.get('/policy', appKey(ctx, 'sponsor:read'), async (c) => {
    const s = (await ctx.db.query('select max_fee_lamports::text, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app::text, enabled from sponsors where id = $1', [sid(c)])).rows[0]
    return c.json({ maxFeeLamports: Number(s.max_fee_lamports), dailyTxPerUser: s.daily_tx_per_user, dailyTxPerApp: s.daily_tx_per_app, dailyLamportsPerApp: s.daily_lamports_per_app, enabled: s.enabled })
  })

  r.put('/policy', appKey(ctx, 'sponsor:admin'), async (c) => {
    const b = await body(
      c,
      z.object({
        maxFeeLamports: z.number().int().min(5_000).max(LIMITS.maxFeeLamports).optional(),
        dailyTxPerUser: z.number().int().min(0).max(LIMITS.dailyTxPerUser).optional(),
        dailyTxPerApp: z.number().int().min(0).max(LIMITS.dailyTxPerApp).optional(),
        dailyLamportsPerApp: z.string().regex(/^\d{1,18}$/).refine((v) => BigInt(v) <= LIMITS.dailyLamportsPerApp, 'above the server ceiling').optional(),
        enabled: z.boolean().optional(),
      }),
    )
    await ctx.db.query(
      `update sponsors set max_fee_lamports = coalesce($2, max_fee_lamports), daily_tx_per_user = coalesce($3, daily_tx_per_user), daily_tx_per_app = coalesce($4, daily_tx_per_app),
              daily_lamports_per_app = coalesce($5::bigint, daily_lamports_per_app), enabled = coalesce($6, enabled) where id = $1`,
      [sid(c), b.maxFeeLamports ?? null, b.dailyTxPerUser ?? null, b.dailyTxPerApp ?? null, b.dailyLamportsPerApp ?? null, b.enabled ?? null],
    )
    await audit(ctx.db, { actor: `appkey:${c.get('appKey')!.id}`, action: 'sponsor.policy_updated', target: `sponsor:${sid(c)}`, detail: b })
    const s = (await ctx.db.query('select max_fee_lamports::text, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app::text, enabled from sponsors where id = $1', [sid(c)])).rows[0]
    return c.json({ maxFeeLamports: Number(s.max_fee_lamports), dailyTxPerUser: s.daily_tx_per_user, dailyTxPerApp: s.daily_tx_per_app, dailyLamportsPerApp: s.daily_lamports_per_app, enabled: s.enabled })
  })

  r.get('/keys', appKey(ctx, 'sponsor:admin'), async (c) => {
    const { rows } = await ctx.db.query('select id, prefix, scopes, label, expires_at, revoked_at, last_used_at, created_at from app_keys where sponsor_id = $1 order by created_at desc', [sid(c)])
    return c.json({ keys: rows })
  })

  /** Rotation = create a new key, move clients to it, revoke the old one. The plaintext is shown once. */
  r.post('/keys', appKey(ctx, 'sponsor:admin'), async (c) => {
    const b = await body(c, z.object({ scopes: z.array(z.enum(['relay', 'sponsor:read', 'sponsor:admin'])).min(1), label: z.string().max(60).optional(), expiresInDays: z.number().int().min(1).max(365).optional() }))
    const k = await createAppKey(ctx.db, sid(c), [...new Set(b.scopes)], b.label, b.expiresInDays)
    await audit(ctx.db, { actor: `appkey:${c.get('appKey')!.id}`, action: 'appkey.created', target: k.id, detail: { scopes: k.scopes } })
    return c.json(k, 201)
  })

  r.delete('/keys/:id', appKey(ctx, 'sponsor:admin'), async (c) => {
    const id = c.req.param('id')
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('No such key.')
    const r2 = await ctx.db.query('update app_keys set revoked_at = now() where id = $1 and sponsor_id = $2 and revoked_at is null returning id', [id, sid(c)])
    if (!r2.rowCount) throw notFound('No such key.')
    await audit(ctx.db, { actor: `appkey:${c.get('appKey')!.id}`, action: 'appkey.revoked', target: id })
    return c.json({ ok: true })
  })
  return r
}

export const requireAppScope = (info: AppKeyInfo | null, scope: Scope) => {
  if (info && !info.scopes.includes(scope)) throw unauthorized(`This app key lacks the ${scope} scope.`)
}
