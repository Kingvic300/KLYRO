import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { vars } from '../utils/request'
import { ApiError, unauthorized } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { PRICING, USD_PER_CALL, devBalance, hashKey, meter, monthCalls } from '../service/connect/connect'

/** An app's API key (x-klyro-key): rate-limited, metered, and refused once free calls and balance run out. */
@Injectable()
export class ConnectKeyGuard implements CanActivate {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}
  async canActivate(h: ExecutionContext) {
    const ctx = this.ctx
    const req = h.switchToHttp().getRequest<Request>()
    const k = req.get('x-klyro-key') ?? ''
    if (!/^klyro_(test|live)_[A-Za-z0-9_-]{20,}$/.test(k)) throw unauthorized('Send your API key in the x-klyro-key header.')
    const { rows } = await ctx.db.query('select id, owner, webhook_url, webhook_secret from dev_apps where key_hash = $1 and revoked_at is null', [hashKey(k)])
    if (!rows[0]) throw unauthorized('Unknown or revoked API key.')
    await rateLimit(ctx.redis, `ck:${rows[0].id}`, 600, 60)
    // Past the free calls, each call needs prepaid balance.
    if ((await monthCalls(ctx, rows[0].id)) >= PRICING.freeCallsPerMonth && (await devBalance(ctx, rows[0].owner)) < USD_PER_CALL)
      throw new ApiError(402, 'balance_required', `This app has used its ${PRICING.freeCallsPerMonth} free calls this month and the developer balance is empty. Top up USDC in the Klyro developer console.`)
    await meter(ctx, rows[0].id, 'call')
    vars(req).set('devApp', rows[0])
    return true
  }
}
