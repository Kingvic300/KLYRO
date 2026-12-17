/** Gno.land: the gas station (a small GNOT top-up), and following GNOT sent to Solana over Gno's bridge. */
import { Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { BodyReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { GnoBridgeService } from '../service/gno-bridge.service'
import { GnoGasService } from '../service/gno-gas.service'

@Controller('v1')
@UseGuards(RateLimit('gno', 30, 60))
export class GnoController {
  constructor(
    @Inject(GnoGasService) private readonly gas: GnoGasService,
    @Inject(GnoBridgeService) private readonly bridge: GnoBridgeService,
  ) {}

  @Get('gno/gas')
  config() {
    return this.gas.config()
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
    return this.bridge.record(wallet, body(z.object({ hash: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) })).hash)
  }

  @Get('stellar/accounts/:address/gno/bridge')
  @UseGuards(StellarAuthGuard)
  bridgeList(@StellarAddress() wallet: string) {
    return this.bridge.list(wallet)
  }
}
