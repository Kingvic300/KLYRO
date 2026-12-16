import { Controller, Get, HttpCode, Inject, Param, Post, Put, UseGuards } from '@nestjs/common'
import { BodyReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { BuyService } from '../service/buy.service'

/** Buy any token with naira, delivered to the buyer's own Klyro account on the chosen chain. */
@Controller('v1/stellar')
export class BuyController {
  constructor(@Inject(BuyService) private readonly svc: BuyService) {}

  @Get('accounts/:address/buy/options')
  @UseGuards(StellarAuthGuard)
  options(@StellarAddress() wallet: string) {
    return this.svc.options(wallet)
  }

  @Get('accounts/:address/btc')
  @UseGuards(StellarAuthGuard)
  btc(@StellarAddress() wallet: string) {
    return this.svc.btc(wallet)
  }

  @Put('accounts/:address/btc')
  @UseGuards(StellarAuthGuard)
  registerBtc(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.registerBtc(wallet, body)
  }

  @Get('accounts/:address/btc/send-info')
  @UseGuards(StellarAuthGuard)
  btcSendInfo(@StellarAddress() wallet: string) {
    return this.svc.btcSendInfo(wallet)
  }

  @Post('accounts/:address/btc/broadcast')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  btcBroadcast(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.btcBroadcast(wallet, body)
  }

  @Post('accounts/:address/buy/quote')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  quote(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.quote(wallet, body)
  }

  @Post('accounts/:address/buy')
  @UseGuards(StellarAuthGuard)
  create(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.create(wallet, body)
  }

  @Get('accounts/:address/buy')
  @UseGuards(StellarAuthGuard)
  list(@StellarAddress() wallet: string) {
    return this.svc.list(wallet)
  }

  @Get('accounts/:address/buy/:id')
  @UseGuards(StellarAuthGuard)
  get(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.get(wallet, id)
  }
}
