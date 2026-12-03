import { Controller, Get, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import type { z } from 'zod'
import { ZQuery } from '../../common/decorators/params'
import { RateLimit } from '../../common/guards/auth.guards'
import { SuiService, accountQuery } from './sui.service'

@Controller('v1/sui')
@UseGuards(RateLimit('sui', 120, 60))
export class SuiController {
  constructor(@Inject(SuiService) private readonly sui: SuiService) {}

  @Get('config')
  config() {
    return this.sui.config()
  }

  @Get('account')
  account(@ZQuery(accountQuery) q: z.infer<typeof accountQuery>) {
    return this.sui.account(q)
  }

  @Post('prepare')
  @HttpCode(200)
  prepare(@Req() req: Request) {
    return this.sui.prepare(req)
  }

  @Post('submit')
  @HttpCode(200)
  submit(@Req() req: Request) {
    return this.sui.submit(req)
  }
}
