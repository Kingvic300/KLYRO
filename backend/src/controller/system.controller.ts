/** Operations: OpenAPI, metrics, cron tick, protocol constants, browser crash reports, SOL price and .sol names. */
import { Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import type { NetworkName } from '../configuration/config'
import { CurrentNetwork, ZBody } from '../decorators/params.decorator'
import { NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { SystemService } from '../service/system.service'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { rateLimit } from '../utils/ratelimit'

const clientError = z.object({
  message: z.string().min(1).max(500),
  stack: z.string().max(4000).optional(),
  path: z.string().startsWith('/').max(200),
  browser: z.string().max(300).optional(),
})

@Controller('v1')
export class SystemController {
  constructor(
    @Inject(SystemService) private readonly system: SystemService,
    @InjectCtx() private readonly ctx: Ctx,
  ) {}

  /** A crash in somebody's browser, so it shows in Admin with the server's own. Open to signed-out pages, hence the limit. */
  @Post('client-errors')
  @HttpCode(204)
  @UseGuards(RateLimit('client-errors', 20, 60))
  async clientError(@ZBody(clientError) e: z.infer<typeof clientError>) {
    // One caller can rotate addresses, so everyone together is capped too: Admin's list cannot be flooded.
    await rateLimit(this.ctx.redis, 'client-errors:all', 600, 3600)
    this.ctx.log.error({ path: e.path, browser: e.browser, err: { message: e.message, stack: e.stack } }, 'browser error')
  }

  @Get('price/sol')
  @UseGuards(RateLimit('price', 120, 60))
  price() {
    return this.system.price()
  }

  @Get('openapi.json')
  openapi() {
    return this.system.openapi()
  }

  @Get('cron/tick')
  tick(@Headers('authorization') auth?: string) {
    return this.system.tick(auth)
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; charset=UTF-8')
  metrics(@Headers('authorization') auth?: string) {
    return this.system.metrics(auth)
  }

  @Get('protocol')
  @UseGuards(NetworkGuard)
  protocol(@CurrentNetwork() network: NetworkName) {
    return this.system.protocol(network)
  }

  @Get('names/:name')
  @UseGuards(NetworkGuard, SessionGuard, RateLimit('names', 60, 60, 'account'))
  name(@Param('name') name: string) {
    return this.system.name(name)
  }
}
