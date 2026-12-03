import { Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import type { AppKeyInfo } from '../configuration/context'
import { Var, ZBody } from '../decorators/params.decorator'
import { AppKeyGuard, AppKeyScope, NetworkGuard, RateLimit } from '../guards/auth.guards'
import { SponsorService, keySchema, policySchema } from '../service/sponsor.service'

/** /v1/sponsor: managed with the app's own key (X-Klyro-App-Key), never a user session. */
@Controller('v1/sponsor')
@UseGuards(NetworkGuard, RateLimit('sponsor-admin', 60, 60), AppKeyGuard)
export class SponsorController {
  constructor(@Inject(SponsorService) private readonly sponsor: SponsorService) {}

  @Get('usage')
  @AppKeyScope('sponsor:read')
  usage(@Var('appKey') k: AppKeyInfo) {
    return this.sponsor.usage(k)
  }

  @Get('policy')
  @AppKeyScope('sponsor:read')
  policy(@Var('appKey') k: AppKeyInfo) {
    return this.sponsor.policy(k)
  }

  @Put('policy')
  @AppKeyScope('sponsor:admin')
  setPolicy(@Var('appKey') k: AppKeyInfo, @ZBody(policySchema) b: z.infer<typeof policySchema>) {
    return this.sponsor.setPolicy(k, b)
  }

  @Get('keys')
  @AppKeyScope('sponsor:admin')
  keys(@Var('appKey') k: AppKeyInfo) {
    return this.sponsor.keys(k)
  }

  @Post('keys')
  @AppKeyScope('sponsor:admin')
  createKey(@Var('appKey') k: AppKeyInfo, @ZBody(keySchema) b: z.infer<typeof keySchema>) {
    return this.sponsor.createKey(k, b)
  }

  @Delete('keys/:id')
  @HttpCode(200)
  @AppKeyScope('sponsor:admin')
  revokeKey(@Var('appKey') k: AppKeyInfo, @Param('id') id: string) {
    return this.sponsor.revokeKey(k, id)
  }
}
