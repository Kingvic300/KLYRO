/**
 * App credentials for SDK integrators. Format kk_<prefix>_<secret>; only SHA-256 is stored.
 * Scopes: relay (sponsor this app's users' fees), sponsor:read (usage), sponsor:admin (policy, keys).
 * A key identifies the paying app. It never stands in for a user's session or passkey signature.
 */
import type { MiddlewareHandler } from '../http/context'
import { randomUUID } from 'node:crypto'
import type { AppKeyInfo, Ctx, Env } from '../context'
import { b64url, randomToken, sha256 } from '../lib/encoding'
import { ApiError, unauthorized } from '../lib/errors'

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

export const requireAppScope = (info: AppKeyInfo | null, scope: Scope) => {
  if (info && !info.scopes.includes(scope)) throw unauthorized(`This app key lacks the ${scope} scope.`)
}
