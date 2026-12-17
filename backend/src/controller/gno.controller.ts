/** Gno.land gas station: whether it is on, and a small GNOT top-up for a signed-in wallet. */
import { Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { BodyReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { GnoGasService } from '../service/gno-gas.service'

@Controller('v1')
@UseGuards(RateLimit('gno', 30, 60))
export class GnoController {
  constructor(@Inject(GnoGasService) private readonly gas: GnoGasService) {}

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
}
