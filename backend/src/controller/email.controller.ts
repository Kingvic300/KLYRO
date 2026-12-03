import { Controller, Delete, Get, HttpCode, Inject, Post, Put, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { z } from 'zod'
import type { SessionInfo } from '../configuration/context'
import { CurrentSession, ZBody } from '../decorators/params.decorator'
import { NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { EmailService, prefsSchema, startSchema, verifySchema } from '../service/email.service'

/** /v1/auth/email/*, /v1/guardians/email and /v1/notifications/*. The address belongs to the signed-in account. */
@Controller('v1')
@UseGuards(NetworkGuard, SessionGuard)
export class EmailController {
  constructor(@Inject(EmailService) private readonly email: EmailService) {}

  @Get('auth/email')
  get(@CurrentSession() s: SessionInfo) {
    return this.email.get(s)
  }

  @Post('auth/email/start')
  @HttpCode(200)
  @UseGuards(RateLimit('email-start', 10, 3600, 'account'))
  start(@CurrentSession() s: SessionInfo, @ZBody(startSchema) b: z.infer<typeof startSchema>) {
    return this.email.start(s, b)
  }

  @Post('auth/email/verify')
  @HttpCode(200)
  @UseGuards(RateLimit('email-verify', 20, 3600, 'account'))
  verify(@CurrentSession() s: SessionInfo, @ZBody(verifySchema) b: z.infer<typeof verifySchema>) {
    return this.email.verify(s, b)
  }

  @Delete('auth/email')
  remove(@CurrentSession() s: SessionInfo) {
    return this.email.remove(s)
  }

  /** Creates this account's email-guardian key. Adding it on-chain is a separate, passkey-signed set_recovery. */
  @Post('guardians/email')
  @UseGuards(RateLimit('guardian-create', 5, 3600, 'account'))
  async createGuardian(@CurrentSession() s: SessionInfo, @Res({ passthrough: true }) res: Response) {
    const out = await this.email.createGuardian(s)
    res.status(out.status)
    return out.body
  }

  @Delete('guardians/email')
  removeGuardian(@CurrentSession() s: SessionInfo) {
    return this.email.removeGuardian(s)
  }

  @Get('notifications/preferences')
  prefs(@CurrentSession() s: SessionInfo) {
    return this.email.prefs(s)
  }

  @Put('notifications/preferences')
  setPrefs(@CurrentSession() s: SessionInfo, @ZBody(prefsSchema) b: z.infer<typeof prefsSchema>) {
    return this.email.setPrefs(s, b)
  }
}
