import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, type Reader } from '../decorators/params.decorator'
import { RateLimit } from '../guards/auth.guards'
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
  recovery(@Param('wallet') wallet: string) {
    return this.svc.recovery(wallet)
  }

  @Post('recovery/:wallet/execute')
  @HttpCode(200)
  @UseGuards(RateLimit('wl:recovery:exec', 10, 600))
  executeRecovery(@Param('wallet') wallet: string) {
    return this.svc.executeRecovery(wallet)
  }
}
