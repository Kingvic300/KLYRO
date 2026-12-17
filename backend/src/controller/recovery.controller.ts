/** Guardian recovery of a Solana smart account: open, approve, cancel, and email-guardian codes. */
import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common'
import type { Request, Response } from 'express'
import type { z } from 'zod'
import type { SessionInfo } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { CurrentNetwork, CurrentSession, IpHash, ZBody, parseBody } from '../decorators/params.decorator'
import { NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { relaySchema } from '../service/relayer/relayer'
import { RecoveryService, approveSchema, codeSchema, openSchema } from '../service/recovery.service'

@Controller('v1/recovery')
@UseGuards(NetworkGuard)
export class RecoveryController {
  constructor(@Inject(RecoveryService) private readonly recovery: RecoveryService) {}

  /** On-chain recovery settings a new device needs to sign the request (all public on-chain data). */
  @Get('state')
  @UseGuards(RateLimit('recovery-state', 30, 60))
  state(@CurrentNetwork() network: NetworkName, @Query('account') account?: unknown) {
    return this.recovery.state(network, typeof account === 'string' ? account : '')
  }

  /** Opens a recovery request. No session (the owner lost their device); the new passkey must sign it. */
  @Post()
  @UseGuards(RateLimit('recovery-open', 5, 3600))
  async open(@CurrentNetwork() network: NetworkName, @IpHash() ip: string, @ZBody(openSchema) b: z.infer<typeof openSchema>, @Res({ passthrough: true }) res: Response) {
    const out = await this.recovery.open(network, ip, b)
    res.status(out.status)
    return out.body
  }

  /** Owner's own requests (alerts land here too). */
  @Get()
  @UseGuards(SessionGuard)
  mine(@CurrentSession() s: SessionInfo) {
    return this.recovery.mine(s)
  }

  /** Resolves an emailed cancel link. Read-only: cancelling still needs the owner's passkey. */
  @Get('cancel-link/:token')
  @UseGuards(RateLimit('cancel-link', 30, 60))
  cancelLink(@Param('token') token: string) {
    return this.recovery.cancelLink(token)
  }

  @Get(':id')
  @UseGuards(RateLimit('recovery-read', 60, 60))
  get(@Param('id') id: string) {
    return this.recovery.get(id)
  }

  /** A guardian's wallet signature over the request's approval message. */
  @Post(':id/approve')
  @HttpCode(200)
  @UseGuards(RateLimit('recovery-approve', 20, 60))
  approve(@Param('id') id: string, @ZBody(approveSchema) b: z.infer<typeof approveSchema>) {
    return this.recovery.approve(id, b)
  }

  /** Email guardian: send a code to the account's verified address. Same answer whether or not one exists. */
  @Post(':id/email/start')
  @HttpCode(200)
  @UseGuards(RateLimit('recovery-email', 5, 3600))
  emailStart(@Param('id') id: string) {
    return this.recovery.emailStart(id)
  }

  @Post(':id/email/approve')
  @HttpCode(200)
  @UseGuards(RateLimit('recovery-email-approve', 10, 3600))
  emailApprove(@Param('id') id: string, @ZBody(codeSchema) b: z.infer<typeof codeSchema>) {
    return this.recovery.emailApprove(id, b)
  }

  /** Owner cancellation: a passkey-signed cancel_recovery action, relayed like any other. */
  @Post(':id/cancel')
  @UseGuards(SessionGuard, RateLimit('relay', 30, 60, 'account'))
  async cancel(@Param('id') id: string, @CurrentSession() s: SessionInfo, @IpHash() ip: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // The request is checked before the body, as before: an unknown id is a 404 whatever the body.
    const out = await this.recovery.cancel(id, s, ip, () => parseBody(req, relaySchema))
    res.status(out.status)
    return out.body
  }
}
