/** Deleting a Klyro account: what still blocks it, and the deletion itself. */
import { Controller, Delete, Get, Headers, HttpCode, Inject, UseGuards } from '@nestjs/common'
import { StellarAddress } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { CloseService } from '../service/close.service'

@Controller('v1/stellar')
export class CloseController {
  constructor(@Inject(CloseService) private readonly svc: CloseService) {}

  @Get('accounts/:address/close')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressClose(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressClose(wallet)
  }

  @Delete('accounts/:address')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddress(@Headers('authorization') authorizationH: string | undefined, @StellarAddress() wallet: string) {
    return this.svc.deleteAccountsByAddress(authorizationH, wallet)
  }
}
