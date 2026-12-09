import { Controller, HttpCode, Inject, Post, UseGuards } from '@nestjs/common'
import { BodyReader, IpHash, type Reader } from '../decorators/params.decorator'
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
}
