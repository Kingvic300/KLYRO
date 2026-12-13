/**
 * Guards: who may call a route. Apply them with @UseGuards in the order they must run, e.g.
 * @UseGuards(NetworkGuard, SessionGuard, RateLimitGuard). Each one stores what it learned on the
 * request (network, session, stellarAddress, appKey), read by the param decorators in ../decorators.
 */
import { Inject, Injectable, SetMetadata, type CanActivate, type ExecutionContext, type Type } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { createHash } from 'node:crypto'
import type { Request } from 'express'
import type { Ctx } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { ApiError, bad, unauthorized } from '../exception/errors'
import { authenticate } from '../service/auth/sessions'
import { rateLimit } from '../utils/ratelimit'
import { lookupAppKey, type Scope } from '../service/sponsor/appkeys'
import { staffOf } from '../service/admin/admin'
import { allowed } from '../service/admin/roles'
import { assertNotLocked } from '../service/stellar/locks'
import { sha256 } from '../utils/encoding'
import { InjectCtx } from '../configuration/ctx'
import { vars } from '../utils/request'
import { TOKEN_TTL } from '../service/stellar/wallet'

const http = (h: ExecutionContext) => h.switchToHttp().getRequest<Request>()

/** Picks one of the server-configured Solana networks from X-Network. The header never supplies an RPC, program or key. */
@Injectable()
export class NetworkGuard implements CanActivate {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}
  canActivate(h: ExecutionContext) {
    const req = http(h)
    const n = (req.get('x-network') ?? 'devnet').toLowerCase()
    if (n !== 'devnet' && n !== 'mainnet') throw bad('X-Network must be devnet or mainnet.', 'invalid_request')
    if (!this.ctx.chains[n as NetworkName]) throw new ApiError(400, 'not_configured', `${n} is not enabled on this deployment.`)
    vars(req).set('network', n)
    return true
  }
}

/** A Solana-account session (Bearer token) on the request's network. Needs NetworkGuard first. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}
  async canActivate(h: ExecutionContext) {
    const req = http(h)
    const m = /^Bearer (\S+)$/.exec(req.get('authorization') ?? '')
    if (!m) throw unauthorized('Sign in first.')
    const s = await authenticate(this.ctx.db, m[1])
    if (!s) throw unauthorized()
    if (s.network !== vars(req).get('network')) throw unauthorized('This sign-in belongs to another network.')
    vars(req).set('session', s)
    return true
  }
}

/** A Stellar wallet signed in with its passkey. A route's :address must be that wallet. */
@Injectable()
export class StellarAuthGuard implements CanActivate {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}
  async canActivate(h: ExecutionContext) {
    const req = http(h)
    const m = /^Bearer (\S+)$/.exec(req.get('authorization') ?? '')
    if (!m) throw unauthorized('Sign in with your passkey first.')
    const key = `st:tok:${createHash('sha256').update(m[1]).digest('hex')}`
    const address = await this.ctx.redis.get(key)
    if (!address) throw unauthorized()
    await this.ctx.redis.expire(key, TOKEN_TTL) // sliding: every use keeps the sign-in alive
    const p = (req.params as Record<string, string>).address
    if (p && p !== address) throw new ApiError(403, 'forbidden', 'This sign-in is for another account.')
    // A locked wallet can still read, and can still report a problem.
    if (req.method !== 'GET' && !/\/(disputes|support(\/[^/]+\/messages)?)\/?$/.test(req.path)) await assertNotLocked(this.ctx, address)
    vars(req).set('stellarAddress', address)
    return true
  }
}

/** Staff only: a session from the email sign-in (see service/admin/admin.ts). */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}
  async canActivate(h: ExecutionContext) {
    const req = http(h)
    const who = await staffOf(this.ctx, req.get('authorization'))
    if (!who) throw unauthorized('Staff only.')
    if (!allowed(who.role, req.method, req.path)) throw new ApiError(403, 'forbidden', `Your role (${who.role}) cannot do this.`)
    return true
  }
}

/* ------------------------------------------------------------------ app keys */

const APP_KEY_SCOPE = 'klyro:appKeyScope'
/** Requires an app key with this scope (X-Klyro-App-Key). Without it, a key is optional but must be valid. */
export const AppKeyScope = (scope: Scope) => SetMetadata(APP_KEY_SCOPE, scope)

@Injectable()
export class AppKeyGuard implements CanActivate {
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}
  async canActivate(h: ExecutionContext) {
    const req = http(h)
    const required = this.reflector.getAllAndOverride<Scope | undefined>(APP_KEY_SCOPE, [h.getHandler(), h.getClass()])
    const key = req.get('x-klyro-app-key')
    let info = null as Awaited<ReturnType<typeof lookupAppKey>>
    if (key) {
      info = await lookupAppKey(this.ctx, key)
      // Legacy sponsor.api_key_hash keys (Part 1) keep working for relay only.
      if (!info) {
        const legacy = (await this.ctx.db.query('select id from sponsors where api_key_hash = $1', [Buffer.from(sha256(key))])).rows[0]
        if (legacy) info = { id: 'legacy', sponsorId: Number(legacy.id), scopes: ['relay'] }
      }
      if (!info) throw new ApiError(401, 'unauthorized', 'Unknown, expired or revoked app key.')
    }
    if (required) {
      if (!info) throw new ApiError(401, 'unauthorized', 'This route needs an app key (X-Klyro-App-Key).')
      const ok = info.scopes.includes(required) || (required === 'sponsor:read' && info.scopes.includes('sponsor:admin'))
      if (!ok) throw new ApiError(403, 'unauthorized', `This app key lacks the ${required} scope.`)
    }
    vars(req).set('appKey', info)
    return true
  }
}

/* ------------------------------------------------------------------ rate limits */

/**
 * A rate-limit guard: `${name}:${ipHash}`, `${name}:a${accountId}` or `${name}:${stellarAddress}` (by 'wallet', after StellarAuthGuard) in Redis. List it in
 * @UseGuards where it should run, e.g. @UseGuards(NetworkGuard, SessionGuard, RateLimit('contacts', 120, 60, 'account')).
 */
export function RateLimit(name: string, max: number | ((ctx: Ctx) => number), windowSec: number, by: 'ip' | 'account' | 'wallet' = 'ip'): Type<CanActivate> {
  @Injectable()
  class LimitGuard implements CanActivate {
    constructor(@InjectCtx() readonly ctx: Ctx) {}
    async canActivate(h: ExecutionContext) {
      const v = vars(http(h))
      const who = by === 'account' ? `a${(v.get('session') as { accountId: number }).accountId}` : by === 'wallet' ? (v.get('stellarAddress') as string) : (v.get('ipHash') as string)
      await rateLimit(this.ctx.redis, `${name}:${who}`, typeof max === 'function' ? max(this.ctx) : max, windowSec)
      return true
    }
  }
  Object.defineProperty(LimitGuard, 'name', { value: `RateLimit_${name.replace(/\W/g, '_')}_${by}` })
  return LimitGuard
}
