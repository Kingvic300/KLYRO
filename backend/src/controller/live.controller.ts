/** The open connection the app keeps while it is on screen: it is told the moment a balance changes, on any chain. */
import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError } from '../exception/errors'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { liveHub } from '../service/live/hub'

const PING_MS = 25_000
/** Then the app reconnects, which checks the sign-in again and picks up new addresses. */
const LONGEST_MS = 30 * 60_000
const MOST_PER_WALLET = 10

@Controller('v1/stellar/accounts/:address')
export class LiveController {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Server-sent events. `change` carries `{ chain }`: read that balance again. */
  @Get('live')
  @UseGuards(RateLimit('st:live', 60, 60), StellarAuthGuard)
  async live(@Param('address') wallet: string, @Res() res: Response) {
    const hub = liveHub(this.ctx)
    if (hub.count(wallet) >= MOST_PER_WALLET) throw new ApiError(429, 'rate_limited', 'Klyro is open in too many places. Close one and try again.')
    let gone = false
    let off = () => {}
    const timers: ReturnType<typeof setTimeout>[] = []
    res.on('close', () => {
      gone = true
      timers.forEach(clearTimeout)
      off()
    })
    const say = (event: string, data: unknown) => void (gone || res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
    off = await hub.listen(wallet, (chain) => say('change', { chain }))
    if (gone) return off()
    // no-transform: a proxy that compresses would hold events back.
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' })
    say('ready', {})
    timers.push(setInterval(() => void (gone || res.write(': ping\n\n')), PING_MS), setTimeout(() => res.end(), LONGEST_MS))
    timers.forEach((t) => t.unref())
  }
}
