/** Relays passkey-signed Solana actions with sponsored fees, and that account's activity feed. */
import { Controller, Get, Inject, Param, Post, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { z } from 'zod'
import type { AppKeyInfo, SessionInfo } from '../configuration/context'
import { CurrentSession, IpHash, Var, ZBody, ZQuery } from '../decorators/params.decorator'
import { AppKeyGuard, NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { relaySchema } from '../service/relayer/relayer'
import { RelayService, activityQuery } from '../service/relay.service'

@Controller('v1')
@UseGuards(NetworkGuard, SessionGuard)
export class RelayController {
  constructor(@Inject(RelayService) private readonly relay: RelayService) {}

  /** A passkey-signed action, paid for by Klyro or by the app whose key is sent. */
  @Post('relay')
  @UseGuards(AppKeyGuard, RateLimit('relay', 30, 60, 'account'))
  async submit(@CurrentSession() s: SessionInfo, @Var('appKey') k: AppKeyInfo | null, @IpHash() ip: string, @ZBody(relaySchema) b: z.infer<typeof relaySchema>, @Res({ passthrough: true }) res: Response) {
    const out = await this.relay.submit(s, b, k, ip)
    res.status(out.status)
    return out.body
  }

  @Get('relay/:id')
  job(@CurrentSession() s: SessionInfo, @Param('id') id: string) {
    return this.relay.job(s, id)
  }

  @Get('activity')
  activity(@CurrentSession() s: SessionInfo, @ZQuery(activityQuery) q: z.infer<typeof activityQuery>) {
    return this.relay.activity(s, q)
  }
}
