import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { StarknetService } from '../service/starknet.service'

/** The Starknet side of a Klyro wallet. `:address` is the Klyro wallet (its Stellar address). */
@Controller('v1/starknet')
export class StarknetController {
  constructor(@Inject(StarknetService) private readonly svc: StarknetService) {}

  @Get('config')
  config() {
    return this.svc.config()
  }

  @Get('health')
  health() {
    return this.svc.health()
  }

  @Get('wallets/:address')
  @UseGuards(RateLimit('sn:state', 120, 60))
  account(@Param('address') address: string) {
    return this.svc.account(address)
  }

  @Get('wallets/:address/incoming')
  @UseGuards(RateLimit('sn:incoming', 30, 60))
  incoming(@Param('address') address: string) {
    return this.svc.incoming(address)
  }

  @Get('wallets/:address/timeline')
  @UseGuards(StellarAuthGuard)
  timeline(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.timeline(wallet, query)
  }

  @Get('receipts/:hash')
  @UseGuards(RateLimit('sn:receipt', 120, 60))
  receipt(@Param('hash') hash: string) {
    return this.svc.receipt(hash)
  }

  @Get('swap/quote')
  @UseGuards(RateLimit('sn:swapq', 60, 60))
  swapQuote(@QueryReader() query: Reader) {
    return this.svc.swapQuote(query)
  }

  @Post('prepare')
  @HttpCode(200)
  @UseGuards(RateLimit('sn:prepare', 60, 60))
  prepare(@BodyReader() body: Reader) {
    return this.svc.prepare(body)
  }

  @Post('submit')
  @HttpCode(200)
  @UseGuards(RateLimit('sn:submit', 30, 60))
  submit(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.submit(ipHash, body)
  }

  @Post('session-hash')
  @HttpCode(200)
  @UseGuards(RateLimit('sn:prepare', 60, 60))
  sessionHash(@BodyReader() body: Reader) {
    return this.svc.sessionHashFor(body)
  }

  @Post('submit-session')
  @HttpCode(200)
  @UseGuards(RateLimit('sn:submit', 30, 60))
  submitSession(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.submitSession(ipHash, body)
  }
}
