import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, StellarAddress, type Reader } from '../../common/decorators/params'
import { StellarAuthGuard } from '../../common/guards/auth.guards'
import { CashoutService } from './cashout.service'

@Controller('v1/stellar')
export class CashoutController {
  constructor(@Inject(CashoutService) private readonly svc: CashoutService) {}

  @Get('cashout/options')
  getCashoutOptions() {
    return this.svc.getCashoutOptions()
  }

  @Post('accounts/:address/cashout/verify-bank')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressCashoutVerifyBank(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressCashoutVerifyBank(wallet, body)
  }

  @Post('accounts/:address/cashout')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressCashout(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressCashout(wallet, body)
  }

  @Post('accounts/:address/cashout/:id/deposit')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressCashoutByIdDeposit(@Param('id') id: string, @StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressCashoutByIdDeposit(id, wallet, body)
  }

  @Get('accounts/:address/cashout')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressCashout(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressCashout(wallet)
  }

  @Get('accounts/:address/cashout/:id')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressCashoutById(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressCashoutById(id, wallet)
  }
}
