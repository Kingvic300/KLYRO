import { Controller, Get, HttpCode, Inject, Param, Post, Query, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { z } from 'zod'
import type { SessionInfo } from '../configuration/context'
import { CurrentSession, ZBody } from '../decorators/params.decorator'
import { NetworkGuard, SessionGuard } from '../guards/auth.guards'
import { ApiError } from '../exception/errors'
import { amountUsdc, bankSchema, customerSchema, ninSchema, orderSchema, type Kind } from '../dtos/ngn.dto'
import { NgnAvailableGuard, NgnService } from '../service/ngn.service'

/** /v1/ngn/* and /v1/offramp/* on the live rail. The Linq webhook has its own controller (no network). */
@Controller('v1')
@UseGuards(NetworkGuard, NgnAvailableGuard)
export class NgnController {
  constructor(@Inject(NgnService) private readonly ngn: NgnService) {}

  @Post('ngn/customers')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  customer(@CurrentSession() s: SessionInfo, @ZBody(customerSchema) b: z.infer<typeof customerSchema>) {
    return this.ngn.customer(s, b)
  }

  @Get('ngn/customers/me')
  @UseGuards(SessionGuard)
  me(@CurrentSession() s: SessionInfo) {
    return this.ngn.me(s)
  }

  @Post('ngn/customers/verify')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  verify(@CurrentSession() s: SessionInfo, @ZBody(ninSchema) b: z.infer<typeof ninSchema>) {
    return this.ngn.verify(s, b.nin)
  }

  @Get('ngn/onramp/rate')
  @UseGuards(SessionGuard)
  onrampRate(@CurrentSession() s: SessionInfo, @Query('amountUsdc') amount?: unknown) {
    return this.ngn.quote(s, 'onramp', amountUsdc(amount))
  }

  @Get('offramp/quote')
  @UseGuards(SessionGuard)
  offrampQuote(@CurrentSession() s: SessionInfo, @Query('amountUsdc') amount?: unknown) {
    return this.ngn.quote(s, 'offramp', amountUsdc(amount))
  }

  @Post('ngn/onramp/orders')
  @UseGuards(SessionGuard)
  onrampOrder(@CurrentSession() s: SessionInfo, @ZBody(orderSchema) b: z.infer<typeof orderSchema>, @Res({ passthrough: true }) res: Response) {
    return this.order(s, 'onramp', b, res)
  }

  @Post('offramp/orders')
  @UseGuards(SessionGuard)
  offrampOrder(@CurrentSession() s: SessionInfo, @ZBody(orderSchema) b: z.infer<typeof orderSchema>, @Res({ passthrough: true }) res: Response) {
    return this.order(s, 'offramp', b, res)
  }

  private async order(s: SessionInfo, kind: Kind, b: z.infer<typeof orderSchema>, res: Response) {
    const out = await this.ngn.order(s, kind, b)
    res.status(out.status)
    return out.body
  }

  @Post('offramp/banks/verify')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  verifyBank(@ZBody(bankSchema) b: z.infer<typeof bankSchema>) {
    return this.ngn.verifyBank(b)
  }

  @Get('ngn/orders/:ref')
  @UseGuards(SessionGuard)
  orderStatus(@CurrentSession() s: SessionInfo, @Param('ref') ref: string) {
    return this.ngn.orderStatus(s, ref)
  }

  @Get('ngn/bills/catalog')
  catalog() {
    return []
  }

  @Post('ngn/bills/orders')
  billOrder() {
    throw new ApiError(503, 'not_configured', 'Bills need a verified provider contract.')
  }
}
