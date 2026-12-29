/** The wallet's own Solana address: its balances, what a send needs, and passing on a payment signed on the phone. */
import { Controller, Get, HttpCode, Inject, Param, Post, Put, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { BodyReader, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { bad } from '../exception/errors'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { SolWalletService } from '../service/sol-wallet.service'

@Controller('v1')
export class SolWalletController {
  constructor(@Inject(SolWalletService) private readonly svc: SolWalletService) {}

  @Get('stellar/accounts/:address/sol')
  @UseGuards(StellarAuthGuard)
  get(@StellarAddress() wallet: string) {
    return this.svc.get(wallet)
  }

  @Put('stellar/accounts/:address/sol')
  @UseGuards(StellarAuthGuard)
  register(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.register(wallet, body(z.object({ address: z.string().max(44) })).address)
  }

  @Get('stellar/accounts/:address/sol/send-info')
  @UseGuards(StellarAuthGuard)
  sendInfo(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.sendInfo(wallet, query(z.object({ to: z.string().max(44).optional() })).to)
  }

  @Post('stellar/accounts/:address/sol/broadcast')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  broadcast(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.broadcast(wallet, body(z.object({ tx: z.string().max(2000) })).tx)
  }

  /** Where a sent payment stands. Public: anyone can ask the network the same. */
  @Get('solana/tx/:id')
  @UseGuards(RateLimit('sol:tx', 120, 60))
  status(@Param('id') id: string, @QueryReader() query: Reader) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(id)) throw bad('That is not a Solana transaction.')
    return this.svc.status(id, query(z.object({ lastValid: z.coerce.number().int().positive() })).lastValid)
  }
}
