/** Solana smart accounts (the original backend): create, look up and read. Stellar accounts are in stellar.controller.ts. */
import { Controller, Get, Headers, Inject, Post, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { z } from 'zod'
import type { SessionInfo } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { CurrentNetwork, CurrentSession, IpHash, ZBody } from '../decorators/params.decorator'
import { NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { bad } from '../exception/errors'
import { AuthService, signInSchema } from '../service/auth.service'
import { AccountsService, createSchema } from '../service/accounts.service'

@Controller('v1/accounts')
@UseGuards(NetworkGuard)
export class AccountsController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Post()
  @UseGuards(RateLimit('register', 10, 60))
  async create(
    @CurrentNetwork() network: NetworkName,
    @IpHash() ip: string,
    @Headers('x-klyro-app-key') appKey: string | undefined,
    @ZBody(createSchema) b: z.infer<typeof createSchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const out = await this.accounts.create(network, ip, appKey, b)
    res.status(201)
    return out
  }

  /** New-device sign-in with a discoverable passkey. Needs a valid assertion; a bare credential id reveals nothing. */
  @Post('lookup')
  @UseGuards(RateLimit('lookup', 10, 60))
  async lookup(@CurrentNetwork() network: NetworkName, @IpHash() ip: string, @ZBody(signInSchema) b: z.infer<typeof signInSchema>, @Res({ passthrough: true }) res: Response) {
    const out = await this.auth.passkeySignIn(network, ip, b, ['lookup', 'session'])
    res.status(200)
    return out
  }

  @Get('lookup')
  lookupGet() {
    throw bad('Lookup needs proof of the passkey: POST /v1/accounts/lookup with a signed challenge (purpose "lookup").', 'assertion_required')
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@CurrentSession() s: SessionInfo) {
    return this.accounts.me(s)
  }
}
