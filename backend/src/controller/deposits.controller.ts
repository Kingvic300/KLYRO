/** The shared deposit address and memo of a wallet, for senders that can only pay a G address. */
import { Controller, Get, Inject, UseGuards } from '@nestjs/common'
import { StellarAddress } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { DepositsService } from '../service/deposits.service'

@Controller('v1/stellar')
export class DepositsController {
  constructor(@Inject(DepositsService) private readonly svc: DepositsService) {}

  @Get('accounts/:address/deposit')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressDeposit(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressDeposit(wallet)
  }
}
