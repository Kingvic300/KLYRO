/** Solana-account sessions (the original backend): challenge, sign in, refresh, log out. Stellar sign-in is in stellar.controller.ts. */
import { Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import type { SessionInfo } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { CurrentNetwork, CurrentSession, IpHash, ZBody } from '../decorators/params.decorator'
import { NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { AuthService, challengeSchema, refreshSchema, signInSchema } from '../service/auth.service'

@Controller('v1/auth')
@UseGuards(NetworkGuard)
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('challenge')
  @HttpCode(200)
  @UseGuards(RateLimit('challenge', 30, 60))
  challenge(@CurrentNetwork() network: NetworkName, @ZBody(challengeSchema) b: z.infer<typeof challengeSchema>) {
    return this.auth.challenge(network, b)
  }

  @Post('session')
  @HttpCode(200)
  @UseGuards(RateLimit('signin', 20, 60))
  signIn(@CurrentNetwork() network: NetworkName, @IpHash() ip: string, @ZBody(signInSchema) b: z.infer<typeof signInSchema>) {
    return this.auth.passkeySignIn(network, ip, b, ['session', 'lookup'])
  }

  @Post('refresh')
  @HttpCode(200)
  @UseGuards(RateLimit('refresh', 30, 60))
  refresh(@CurrentNetwork() network: NetworkName, @ZBody(refreshSchema) b: z.infer<typeof refreshSchema>) {
    return this.auth.refresh(network, b)
  }

  @Get('session')
  @UseGuards(SessionGuard)
  session(@CurrentSession() s: SessionInfo) {
    return this.auth.session(s)
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  logout(@CurrentSession() s: SessionInfo) {
    return this.auth.logout(s)
  }

  @Post('logout-all')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  logoutAll(@CurrentSession() s: SessionInfo, @CurrentNetwork() network: NetworkName) {
    return this.auth.logoutAll(s, network)
  }
}
