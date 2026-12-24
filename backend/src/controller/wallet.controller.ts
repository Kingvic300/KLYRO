import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, QueryValue, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { WalletService } from '../service/wallet.service'

/** The whole Klyro wallet, across its chains: one confirmation for several accounts. */
@Controller('v1/wallet')
export class WalletController {
  constructor(@Inject(WalletService) private readonly svc: WalletService) {}

  @Post('joint')
  @HttpCode(200)
  @UseGuards(RateLimit('wl:joint', 60, 60))
  joint(@BodyReader() body: Reader) {
    return this.svc.joint(body)
  }

  @Post('joint/submit')
  @HttpCode(200)
  @UseGuards(RateLimit('wl:submit', 30, 60))
  submit(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.submit(ipHash, body)
  }

  @Get('accounts')
  @UseGuards(RateLimit('wl:accounts', 60, 60))
  accounts(@QueryReader() query: Reader) {
    return this.svc.accounts(query)
  }

  @Post('recovery')
  @HttpCode(200)
  @UseGuards(RateLimit('wl:recovery', 10, 3600))
  startRecovery(@BodyReader() body: Reader) {
    return this.svc.startRecovery(body)
  }

  @Get('recovery/:wallet')
  @UseGuards(RateLimit('wl:recovery:get', 120, 60))
  recovery(@Param('wallet') wallet: string, @QueryValue('key') key?: string) {
    return this.svc.recovery(wallet, key)
  }

  @Post('recovery/:wallet/execute')
  @HttpCode(200)
  @UseGuards(RateLimit('wl:recovery:exec', 10, 600))
  executeRecovery(@Param('wallet') wallet: string) {
    return this.svc.executeRecovery(wallet)
  }

  @Get('moves')
  moveInfo() {
    return this.svc.moveInfo()
  }

  @Post('accounts/:address/moves')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard, RateLimit('wl:move', 30, 3600))
  quoteMove(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.quoteMove(wallet, body)
  }

  @Post('accounts/:address/moves/:id/deposit')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  depositMove(@StellarAddress() wallet: string, @Param('id') id: string, @BodyReader() body: Reader) {
    return this.svc.depositMove(wallet, id, body)
  }

  @Get('accounts/:address/moves/:id')
  @UseGuards(StellarAuthGuard)
  getMove(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.svc.getMove(wallet, id)
  }
}
