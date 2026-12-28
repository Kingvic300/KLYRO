/** Cash out USDC to a Nigerian bank: options, bank check, order, deposit, cancel and status. */
import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { CashoutService } from '../service/cashout.service'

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

  @Post('accounts/:address/cashout/any')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressCashoutAny(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressCashoutAny(wallet, body)
  }

  @Post('accounts/:address/cashout/:id/deposit')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressCashoutByIdDeposit(@Param('id') id: string, @StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressCashoutByIdDeposit(id, wallet, body)
  }

  @Post('accounts/:address/cashout/:id/cancel')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressCashoutByIdCancel(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressCashoutByIdCancel(id, wallet)
  }

  @Get('accounts/:address/cashout')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressCashout(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressCashout(wallet, query)
  }

  @Get('accounts/:address/cashout/:id')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressCashoutById(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressCashoutById(id, wallet)
  }
}
