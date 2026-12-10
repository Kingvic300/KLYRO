import { Controller, Get, Inject, UseGuards } from '@nestjs/common'
import { StellarAddress } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { IdentityService } from '../service/identity.service'

/** The signed-in person's Klyro identity: one per person, with an account on every chain Klyro runs. */
@Controller('v1/me')
export class IdentityController {
  constructor(@Inject(IdentityService) private readonly svc: IdentityService) {}

  @Get('accounts')
  @UseGuards(RateLimit('me:accounts', 60, 60), StellarAuthGuard)
  accounts(@StellarAddress() address: string) {
    return this.svc.accounts(address)
  }
}
