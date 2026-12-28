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

  /** A claim link, for whoever opens it: what is in it, who sent it, and whether it was taken. */
  @Get('links/:key')
  link(@Param('key') key: string) {
    return this.sui.link(key)
  }

  @Post('links/:key/claim')
  @HttpCode(200)
  @UseGuards(RateLimit('sui-claim', 20, 60))
  claim(@Param('key') key: string, @BodyReader() body: Reader) {
    return this.sui.claimPrepare(key, body)
  }

  @Post('links/:key/claim/submit')
  @HttpCode(200)
  @UseGuards(RateLimit('sui-claim', 20, 60))
  claimSubmit(@Param('key') key: string, @BodyReader() body: Reader) {
    return this.sui.claimSubmit(key, body)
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

  /** Keeps the wallet's Sui address when its devices changed. */
  @Post('accounts/:address/sui/keep')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  keepAddress(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.sui.keepAddress(wallet, body)
  }

  /** Names the recovery code on the wallet's Sui address, or takes it off. */
  @Post('accounts/:address/sui/recovery')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  coverWithCode(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.sui.coverWithCode(wallet, body)
  }

  @Get('accounts/:address/sui/links')
  @UseGuards(StellarAuthGuard)
  links(@StellarAddress() wallet: string) {
    return this.sui.links(wallet)
  }

  @Post('accounts/:address/sui/links')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  linkPrepare(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.sui.linkPrepare(wallet, body)
  }

  @Post('accounts/:address/sui/links/:key/cancel')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  linkCancel(@StellarAddress() wallet: string, @Param('key') key: string, @BodyReader() body: Reader) {
    return this.sui.linkCancel(wallet, key.slice(0, 80), body)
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
