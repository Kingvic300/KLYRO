import type { Context, MiddlewareHandler } from '../http/context'
import type { Request } from 'express'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import type { NetworkName } from '../config'
import { ApiError, bad, unauthorized } from './errors'
import { authenticate } from '../auth/sessions'
import { hmacHex } from './encoding'
import { rateLimit } from './ratelimit'

export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw bad('Body must be JSON.')
  }
  const r = schema.safeParse(raw)
  if (!r.success) throw bad(`Invalid request: ${r.error.issues.map((i) => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}`)
  return r.data
}

export function query<T extends z.ZodType>(c: Context, schema: T): z.infer<T> {
  const r = schema.safeParse(c.req.query())
  if (!r.success) throw bad(`Invalid query: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`)
  return r.data
}

export function clientIp(ctx: Ctx, req: Request) {
  if (ctx.cfg.TRUST_PROXY) {
    const f = req.get('x-forwarded-for')?.split(',')[0]?.trim()
    if (f) return f
  }
  // Tests speak to a real local socket; they name the client they are pretending to be.
  if (ctx.cfg.NODE_ENV === 'test') {
    const t = req.get('x-test-ip')
    if (t) return t
  }
  return req.socket?.remoteAddress ?? 'local'
}

/** Picks one of the server-configured networks. The header can never supply an RPC, program or key. */
export function withNetwork(ctx: Ctx): MiddlewareHandler<Env> {
  return async (c, next) => {
    const h = (c.req.header('x-network') ?? 'devnet').toLowerCase()
    if (h !== 'devnet' && h !== 'mainnet') throw bad('X-Network must be devnet or mainnet.', 'invalid_request')
    if (!ctx.chains[h as NetworkName]) throw new ApiError(400, 'not_configured', `${h} is not enabled on this deployment.`)
    c.set('network', h as NetworkName)
    c.set('ipHash', hmacHex(ctx.cfg.IP_HASH_SECRET, clientIp(ctx, c.raw)))
    await next()
  }
}

export function requireSession(ctx: Ctx): MiddlewareHandler<Env> {
  return async (c, next) => {
    const h = c.req.header('authorization') ?? ''
    const m = /^Bearer (\S+)$/.exec(h)
    if (!m) throw unauthorized('Sign in first.')
    const s = await authenticate(ctx.db, m[1])
    if (!s) throw unauthorized()
    if (s.network !== c.get('network')) throw unauthorized('This sign-in belongs to another network.')
    c.set('session', s)
    await next()
  }
}

export const limit = (ctx: Ctx, name: string, max: number, windowSec: number, by: 'ip' | 'account' = 'ip'): MiddlewareHandler<Env> =>
  async (c, next) => {
    const who = by === 'account' ? `a${c.get('session').accountId}` : c.get('ipHash')
    await rateLimit(ctx.redis, `${name}:${who}`, max, windowSec)
    await next()
  }

export const b64Field = z.string().min(1).max(4096).regex(/^[A-Za-z0-9_\-+/]+={0,2}$/, 'must be base64 or base64url')
export const assertionSchema = z.object({
  credentialId: z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/, 'must be base64url'),
  authenticatorData: b64Field,
  clientDataJSON: b64Field,
  signature: b64Field,
})
export const u64String = z.string().regex(/^\d{1,20}$/).transform((s) => BigInt(s)).refine((n) => n <= 0xffff_ffff_ffff_ffffn, 'out of u64 range')
