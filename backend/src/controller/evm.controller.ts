import { Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import { IpHash, StellarAddress, parseQuery } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { EvmWalletService } from '../service/evm-wallet.service'
import { EvmService, accountQuery } from '../service/evm.service'

/** Claim links on Base and Monad, for whoever opens one. No sign-in: the link's key is the proof. */
@Controller('v1/evm/links')
@UseGuards(RateLimit('evm-links', 40, 60))
export class EvmLinkController {
  constructor(@Inject(EvmWalletService) private readonly w: EvmWalletService) {}

  /** What is in it, who sent it, and whether it was taken. */
  @Get(':key')
  link(@Param('key') key: string) {
    return this.w.link(key)
  }

  @Post(':key/claim')
  @HttpCode(200)
  claim(@Param('key') key: string, @Req() req: Request) {
    return this.w.claimPrepare(key, req)
  }

  @Post(':key/claim/submit')
  @HttpCode(200)
  claimSubmit(@Param('key') key: string, @Req() req: Request) {
    return this.w.claimSubmit(key, req)
  }
}

@Controller('v1/evm')
export class EvmController {
  constructor(@Inject(EvmService) private readonly evm: EvmService) {}

  @Get('account')
  async account(@IpHash() ip: string, @Req() req: Request) {
    // The limit counts before the query is checked, as before.
    await this.evm.limit(ip)
    return this.evm.account(parseQuery(req, accountQuery))
  }
}

/** Klyro smart wallets on Ethereum, Base and Monad: prepare (sponsored), then submit with the passkey's signature. */
@Controller('v1/evm/wallet')
@UseGuards(RateLimit('evm-wallet', 60, 60))
export class EvmWalletController {
  constructor(@Inject(EvmWalletService) private readonly w: EvmWalletService) {}

  @Get('config')
  config() {
    return this.w.config()
  }

  /** What USDC buys of the network's own coin there now. */
  @Get('swap/quote')
  swapQuote(@Req() req: Request) {
    return this.w.swapPrice(req)
  }

  @Post('prepare')
  @HttpCode(200)
  prepare(@Req() req: Request) {
    return this.w.prepare(req)
  }

  /** Makes the wallet's owners on one network its passkeys on Stellar: a new device added, a removed one taken off. */
  @Post('devices/prepare')
  @HttpCode(200)
  prepareDevices(@Req() req: Request) {
    return this.w.prepareDevices(req)
  }

  /** Sets the recovery code's address as an owner on one network, or takes it off. */
  @Post('recovery/prepare')
  @HttpCode(200)
  prepareRecovery(@Req() req: Request) {
    return this.w.prepareRecovery(req)
  }

  @Post('submit')
  @HttpCode(200)
  submit(@Req() req: Request) {
    return this.w.submit(req)
  }
}

@Controller('v1/stellar')
@UseGuards(RateLimit('evm-wallet', 60, 60))
export class EvmWalletHomeController {
  constructor(@Inject(EvmWalletService) private readonly w: EvmWalletService) {}

  @Get('accounts/:address/evm')
  @UseGuards(StellarAuthGuard)
  home(@StellarAddress() wallet: string) {
    return this.w.home(wallet)
  }

  @Get('accounts/:address/evm/burns')
  @UseGuards(StellarAuthGuard)
  burns(@StellarAddress() wallet: string) {
    return this.w.burns(wallet)
  }

  /** The wallet's claim links on these networks. */
  @Get('accounts/:address/evm/links')
  @UseGuards(StellarAuthGuard)
  links(@StellarAddress() wallet: string) {
    return this.w.links(wallet)
  }

  /** Making one, or taking its money back: both are then signed and sent through /v1/evm/wallet/submit. */
  @Post('accounts/:address/evm/links')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  linkPrepare(@StellarAddress() wallet: string, @Req() req: Request) {
    return this.w.linkPrepare(wallet, req)
  }

  @Post('accounts/:address/evm/links/:key/cancel')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  linkCancel(@StellarAddress() wallet: string, @Param('key') key: string, @Req() req: Request) {
    return this.w.linkCancel(wallet, key, req)
  }
}
