import { Controller, Delete, Get, HttpCode, Inject, Post, Put, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { StellarAddress, ZBody } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { StellarEmailService, stellarEmailReceipts, stellarEmailStart, stellarEmailVerify } from '../service/stellar-email.service'

/** /v1/stellar/accounts/:address/email: the signed-in Stellar wallet's email for security alerts. */
@Controller('v1/stellar/accounts/:address/email')
@UseGuards(StellarAuthGuard)
export class StellarEmailController {
  constructor(@Inject(StellarEmailService) private readonly svc: StellarEmailService) {}

  @Get()
  get(@StellarAddress() wallet: string) {
    return this.svc.get(wallet)
  }

  @Post('start')
  @HttpCode(200)
  @UseGuards(RateLimit('st:email-start', 10, 3600, 'wallet'))
  start(@StellarAddress() wallet: string, @ZBody(stellarEmailStart) b: z.infer<typeof stellarEmailStart>) {
    return this.svc.start(wallet, b)
  }

  @Post('verify')
  @HttpCode(200)
  @UseGuards(RateLimit('st:email-verify', 20, 3600, 'wallet'))
  verify(@StellarAddress() wallet: string, @ZBody(stellarEmailVerify) b: z.infer<typeof stellarEmailVerify>) {
    return this.svc.verify(wallet, b)
  }

  @Put('receipts')
  receipts(@StellarAddress() wallet: string, @ZBody(stellarEmailReceipts) b: z.infer<typeof stellarEmailReceipts>) {
    return this.svc.receipts(wallet, b)
  }

  @Delete()
  remove(@StellarAddress() wallet: string) {
    return this.svc.remove(wallet)
  }
}
