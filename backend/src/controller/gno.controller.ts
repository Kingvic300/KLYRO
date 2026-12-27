/** Gno.land: the wallet's address, the gas station (one free GNOT top-up for each wallet), buying and selling GNOT with Klyro, and Gno's bridge to and from Solana. */
import { Controller, Get, HttpCode, Inject, Param, Post, Put, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { BodyReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { GnoBridgeService } from '../service/gno-bridge.service'
import { GnoDeskService } from '../service/gno-desk.service'
import { GnoGasService } from '../service/gno-gas.service'
import { GnoWalletService } from '../service/gno-wallet.service'

const HASH = z.object({ hash: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) })

@Controller('v1')
@UseGuards(RateLimit('gno', 30, 60))
export class GnoController {
  constructor(
    @Inject(GnoGasService) private readonly gas: GnoGasService,
    @Inject(GnoBridgeService) private readonly bridge: GnoBridgeService,
    @Inject(GnoDeskService) private readonly desk: GnoDeskService,
    @Inject(GnoWalletService) private readonly wallets: GnoWalletService,
  ) {}

  @Get('stellar/accounts/:address/gno')
  @UseGuards(StellarAuthGuard)
  wallet(@StellarAddress() wallet: string) {
    return this.wallets.get(wallet)
  }

  @Put('stellar/accounts/:address/gno')
  @UseGuards(StellarAuthGuard)
  register(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.wallets.register(wallet, body(z.object({ address: z.string().max(64) })).address)
  }

  @Get('gno/fee')
  sendFee() {
    return this.wallets.sendFee()
  }

  @Get('gno/gas')
  config() {
    return this.gas.config()
  }

  @Get('stellar/accounts/:address/gno/gas')
  @UseGuards(StellarAuthGuard)
  gasStatus(@StellarAddress() wallet: string) {
    return this.gas.status(wallet)
  }

  @Post('stellar/accounts/:address/gno/gas')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  grant(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.gas.grant(wallet, body(z.object({ address: z.string().max(64) })).address)
  }

  @Get('gno/bridge')
  bridgeConfig() {
    return this.bridge.config()
  }

  @Post('stellar/accounts/:address/gno/bridge')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  bridgeRecord(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.bridge.record(wallet, body(HASH).hash)
  }

  @Get('stellar/accounts/:address/gno/bridge')
  @UseGuards(StellarAuthGuard)
  bridgeList(@StellarAddress() wallet: string) {
    return this.bridge.list(wallet)
  }

  @Get('gno/bridge/arrivals/quote/:sender')
  arrivalQuote(@Param('sender') sender: string) {
    return this.bridge.arrivalQuote(sender)
  }

  @Post('stellar/accounts/:address/gno/arrivals')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  arrivalPrepare(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.bridge.prepareArrival(wallet, body(z.object({ sender: z.string().max(64), recipient: z.string().max(64), ugnot: z.string().regex(/^[1-9]\d{0,14}$/) })))
  }

  @Get('stellar/accounts/:address/gno/arrivals')
  @UseGuards(StellarAuthGuard)
  arrivals(@StellarAddress() wallet: string) {
    return this.bridge.arrivals(wallet)
  }

  @Get('gno/desk')
  deskConfig() {
    return this.desk.config()
  }

  @Get('stellar/accounts/:address/gno/orders')
  @UseGuards(StellarAuthGuard)
  orders(@StellarAddress() wallet: string) {
    return this.desk.list(wallet)
  }

  @Post('stellar/accounts/:address/gno/orders')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  order(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.desk.order(wallet, body(z.object({ side: z.enum(['buy', 'sell']), amount: z.string().regex(/^\d{1,9}(\.\d{1,7})?$/), gnoAddress: z.string().max(64) })))
  }

  @Post('stellar/accounts/:address/gno/orders/:id/deposit')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deposited(@StellarAddress() wallet: string, @Param('id') id: string, @BodyReader() body: Reader) {
    return this.desk.deposited(wallet, id, body(HASH).hash)
  }

  @Post('stellar/accounts/:address/gno/orders/:id/cancel')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  cancel(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.desk.cancel(wallet, id)
  }
}
