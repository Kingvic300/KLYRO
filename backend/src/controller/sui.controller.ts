/** Sui transfers and swaps from a passkey address with sponsored gas, guardian rescues, and phone approvals. */
import { Controller, Get, Headers, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import type { z } from 'zod'
import { BodyReader, StellarAddress, ZQuery, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { SuiService, accountQuery } from '../service/sui.service'

@Controller('v1/sui')
@UseGuards(RateLimit('sui', 120, 60))
export class SuiController {
  constructor(@Inject(SuiService) private readonly sui: SuiService) {}

  @Get('config')
  config() {
    return this.sui.config()
  }

  @Get('account')
  account(@ZQuery(accountQuery) q: z.infer<typeof accountQuery>) {
    return this.sui.account(q)
  }

  @Post('prepare')
  @HttpCode(200)
  prepare(@Req() req: Request) {
    return this.sui.prepare(req)
  }

  @Post('swap/quote')
  @HttpCode(200)
  swapQuote(@BodyReader() body: Reader) {
    return this.sui.swapQuote(body)
  }

  @Post('swap/prepare')
  @HttpCode(200)
  swapPrepare(@Req() req: Request) {
    return this.sui.swapPrepare(req)
  }

  @Post('submit')
  @HttpCode(200)
  submit(@Req() req: Request) {
    return this.sui.submit(req)
  }

  /** A guardian rescue (public: what it moves and where are on Sui anyway). */
  @Get('rescues/:id')
  rescue(@Param('id') id: string) {
    return this.sui.getRescue(id.slice(0, 64))
  }
}

/** A computer's Sui transfer, sent to the wallet's phone to approve (with Stellar's approvals). */
@Controller('v1/stellar')
@UseGuards(RateLimit('sui', 120, 60))
export class SuiApprovalController {
  constructor(@Inject(SuiService) private readonly sui: SuiService) {}

  @Get('accounts/:address/sui')
  @UseGuards(StellarAuthGuard)
  home(@StellarAddress() wallet: string) {
    return this.sui.home(wallet)
  }

  @Post('accounts/:address/sui/rescues')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  rescue(@StellarAddress() ward: string, @BodyReader() body: Reader) {
    return this.sui.rescue(ward, body)
  }

  @Post('accounts/:address/sui/rescues/:id/sign')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  signRescue(@StellarAddress() guardian: string, @Param('id') id: string, @BodyReader() body: Reader) {
    return this.sui.signRescue(guardian, id.slice(0, 64), body)
  }

  @Post('accounts/:address/sui/approvals')
  @UseGuards(StellarAuthGuard)
  approval(@StellarAddress() wallet: string, @Headers('user-agent') ua: string | undefined, @BodyReader() body: Reader) {
    return this.sui.approval(wallet, ua, body)
  }
}
