import { Controller, Get, Inject, UseGuards } from '@nestjs/common'
import { StellarAddress } from '../../common/decorators/params'
import { StellarAuthGuard } from '../../common/guards/auth.guards'
import { DepositsService } from './deposits.service'

@Controller('v1/stellar')
export class DepositsController {
  constructor(@Inject(DepositsService) private readonly svc: DepositsService) {}

  @Get('accounts/:address/deposit')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressDeposit(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressDeposit(wallet)
  }
}
