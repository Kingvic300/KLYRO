import { Controller, Get, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import { IpHash, StellarAddress, parseQuery } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { EvmWalletService } from '../service/evm-wallet.service'
import { EvmService, accountQuery } from '../service/evm.service'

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
}
