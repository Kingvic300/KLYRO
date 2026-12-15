/** Shared request schemas, and the client IP as Klyro sees it. */
import type { Request } from 'express'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'

export function clientIp(ctx: Ctx, req: Request) {
  if (ctx.cfg.TRUST_PROXY) {
    // Each proxy adds the address it saw to the end of the list. Counting from the end skips anything the
    // caller put in front, so a made-up first entry cannot pick the address that is rate limited or logged.
    const hops = Math.max(1, ctx.cfg.TRUSTED_PROXY_HOPS)
    const list = (req.get('x-forwarded-for') ?? '').split(',').map((x) => x.trim()).filter(Boolean)
    const f = list[Math.max(0, list.length - hops)]
    if (f) return f
  }
  // Tests speak to a real local socket; they name the client they are pretending to be.
  if (ctx.cfg.NODE_ENV === 'test') {
    const t = req.get('x-test-ip')
    if (t) return t
  }
  return req.socket?.remoteAddress ?? 'local'
}

export const b64Field = z.string().min(1).max(4096).regex(/^[A-Za-z0-9_\-+/]+={0,2}$/, 'must be base64 or base64url')
export const assertionSchema = z.object({
  credentialId: z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/, 'must be base64url'),
  authenticatorData: b64Field,
  clientDataJSON: b64Field,
  signature: b64Field,
})
export const u64String = z.string().regex(/^\d{1,20}$/).transform((s) => BigInt(s)).refine((n) => n <= 0xffff_ffff_ffff_ffffn, 'out of u64 range')
