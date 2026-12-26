/** USDC between chains for any wallet, by Circle CCTP: routes, price, unsigned transactions, status and the last step. */
import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, type Reader } from '../decorators/params.decorator'
import { RateLimit } from '../guards/auth.guards'
import { UsdcBridgeService } from '../service/usdc-bridge.service'

@Controller('v1/bridge')
@UseGuards(RateLimit('usdc-bridge', 90, 60))
export class UsdcBridgeController {
  constructor(@Inject(UsdcBridgeService) private readonly svc: UsdcBridgeService) {}

  @Get('routes')
  routes() {
    return this.svc.routes()
  }

  @Post('quote')
  @HttpCode(200)
  quote(@BodyReader() body: Reader) {
    return this.svc.quote(body)
  }

  /** Unsigned transactions for the sender's own wallet. */
  @Post('transfers')
  @HttpCode(200)
  prepare(@BodyReader() body: Reader) {
    return this.svc.prepare(body)
  }

  @Get('transfers/:from/:txHash')
  status(@Param('from') from: string, @Param('txHash') txHash: string) {
    return this.svc.status(from, txHash)
  }

  @Post('transfers/:from/:txHash/claim')
  @HttpCode(200)
  claim(@Param('from') from: string, @Param('txHash') txHash: string, @BodyReader() body: Reader) {
    return this.svc.claim(from, txHash, body)
  }
}
