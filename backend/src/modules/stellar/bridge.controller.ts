import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, StellarAddress, type Reader } from '../../common/decorators/params'
import { StellarAuthGuard } from '../../common/guards/auth.guards'
import { BridgeService } from './bridge.service'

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
}
