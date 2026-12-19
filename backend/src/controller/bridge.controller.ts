/** Sending out of Stellar through NEAR Intents (bridge), and receiving other chains' coins as USDC (receive). */
import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { BridgeService } from '../service/bridge.service'

@Controller('v1/stellar')
export class BridgeController {
  constructor(@Inject(BridgeService) private readonly svc: BridgeService) {}

  @Get('bridge/options')
  getBridgeOptions() {
    return this.svc.getBridgeOptions()
  }

  @Post('accounts/:address/bridge')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressBridge(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressBridge(wallet, body)
  }

  @Post('accounts/:address/bridge/:id/deposit')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressBridgeByIdDeposit(@Param('id') id: string, @StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressBridgeByIdDeposit(id, wallet, body)
  }

  @Get('accounts/:address/bridge')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressBridge(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressBridge(wallet)
  }

  @Get('accounts/:address/bridge/:id')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressBridgeById(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressBridgeById(id, wallet)
  }

  /** Receiving BTC, USDT, USDC and MON from other chains, as USDC in the account. */
  @Get('receive/options')
  getReceiveOptions() {
    return this.svc.getReceiveOptions()
  }

  @Post('accounts/:address/receive')
  @HttpCode(201)
  @UseGuards(StellarAuthGuard)
  postReceive(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postReceive(wallet, body)
  }

  @Get('accounts/:address/receive')
  @UseGuards(StellarAuthGuard)
  listReceive(@StellarAddress() wallet: string) {
    return this.svc.listReceive(wallet)
  }

  @Get('accounts/:address/receive/:id')
  @UseGuards(StellarAuthGuard)
  getReceive(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getReceive(id, wallet)
  }
}
