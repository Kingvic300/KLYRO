import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common'
import type { Request } from 'express'
import { tap } from 'rxjs'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { audit } from '../data/audit'
import { staffOf } from '../service/admin/admin'
import { rawBody, vars } from '../utils/request'

/** Writes every successful staff change (POST, DELETE) to the audit log: who, what route, which target. */
@Injectable()
export class StaffAuditInterceptor implements NestInterceptor {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}
  intercept(h: ExecutionContext, next: CallHandler) {
    const req = h.switchToHttp().getRequest<Request>()
    if (req.method === 'GET') return next.handle()
    return next.handle().pipe(
      tap(async () => {
        const who = await staffOf(this.ctx, req.headers.authorization).catch(() => null)
        const actor = who ? `staff:${who.email}` : 'staff:unknown'
        const route = (req.route as { path?: string } | undefined)?.path ?? req.path
        const params = req.params as Record<string, string>
        let body: Record<string, unknown> = {}
        try {
          const b = JSON.parse(rawBody(req)?.toString('utf8') || '{}')
          if (b && typeof b === 'object') body = b
        } catch {}
        // Notes and decisions only: never the whole body.
        const detail = Object.fromEntries(Object.entries(body).filter(([k]) => ['approve', 'note', 'wallet', 'confirmFailed', 'address', 'email', 'enabled', 'reason', 'role', 'locked'].includes(k)))
        await audit(this.ctx.db, { actor, action: `admin ${req.method} ${route}`, target: Object.values(params)[0], detail, ipHash: vars(req).get('ipHash') as string | undefined }).catch((e: Error) => this.ctx.log.warn({ err: e.message }, 'audit failed'))
      }),
    )
  }
}
