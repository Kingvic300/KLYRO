/** Profile pictures: look up by address, and set your own. */
import { Controller, Get, HttpCode, Inject, Put, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { StellarAddress, ZBody, ZQuery } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { AvatarsService, avatarBody, avatarsQuery } from '../service/avatars.service'

@Controller('v1/stellar')
export class AvatarsController {
  constructor(@Inject(AvatarsService) private readonly svc: AvatarsService) {}

  @Get('avatars')
  @UseGuards(RateLimit('st:avatars', 120, 60, 'ip'))
  lookup(@ZQuery(avatarsQuery) q: z.infer<typeof avatarsQuery>) {
    return this.svc.lookup(q)
  }

  @Put('accounts/:address/avatar')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard, RateLimit('st:avatar-set', 30, 3600, 'wallet'))
  set(@StellarAddress() wallet: string, @ZBody(avatarBody) b: z.infer<typeof avatarBody>) {
    return this.svc.set(wallet, b)
  }
}
