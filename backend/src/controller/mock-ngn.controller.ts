import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common'
import type { Request, Response } from 'express'
import type { z } from 'zod'
import type { SessionInfo } from '../configuration/context'
import { CurrentSession, ZBody } from '../decorators/params.decorator'
import { rawBody } from '../utils/request'
import { NetworkGuard, SessionGuard } from '../guards/auth.guards'
import { amountUsdc, bankSchema, customerSchema, ninSchema, orderSchema, type Kind } from '../dtos/ngn.dto'
import { MockNgnService } from '../service/mock-ngn.service'

/** The NAIRA_MOCK stand-in: same paths and shapes as NgnController, every route signed in. */
@Controller('v1')
@UseGuards(NetworkGuard, SessionGuard)
export class MockNgnController {
  constructor(@Inject(MockNgnService) private readonly ngn: MockNgnService) {}

  @Post('ngn/customers')
  @HttpCode(200)
  customer(@CurrentSession() s: SessionInfo, @ZBody(customerSchema) _b: z.infer<typeof customerSchema>) {
    return this.ngn.customer(s.accountId)
  }

  @Get('ngn/customers/me')
  me(@CurrentSession() s: SessionInfo) {
    return this.ngn.me(s.accountId)
  }

  @Post('ngn/customers/verify')
  @HttpCode(200)
  verify(@CurrentSession() s: SessionInfo, @ZBody(ninSchema) b: z.infer<typeof ninSchema>) {
    return this.ngn.verify(s.accountId, b.nin)
  }

  @Get('ngn/onramp/rate')
  onrampRate(@CurrentSession() s: SessionInfo, @Query('amountUsdc') amount?: unknown) {
    return this.ngn.quote(s.accountId, 'onramp', amountUsdc(amount))
  }

  @Get('offramp/quote')
  offrampQuote(@CurrentSession() s: SessionInfo, @Query('amountUsdc') amount?: unknown) {
    return this.ngn.quote(s.accountId, 'offramp', amountUsdc(amount))
  }

  @Post('ngn/onramp/orders')
  onrampOrder(@CurrentSession() s: SessionInfo, @ZBody(orderSchema) b: z.infer<typeof orderSchema>, @Res({ passthrough: true }) res: Response) {
    return this.order(s, 'onramp', b, res)
  }

  @Post('offramp/orders')
  offrampOrder(@CurrentSession() s: SessionInfo, @ZBody(orderSchema) b: z.infer<typeof orderSchema>, @Res({ passthrough: true }) res: Response) {
    return this.order(s, 'offramp', b, res)
  }

  private order(s: SessionInfo, kind: Kind, b: z.infer<typeof orderSchema>, res: Response) {
    const out = this.ngn.order(s.accountId, kind, b)
    res.status(out.status)
    return out.body
  }

  @Post('offramp/banks/verify')
  @HttpCode(200)
  verifyBank(@ZBody(bankSchema) _b: z.infer<typeof bankSchema>) {
    return this.ngn.verifyBank()
  }

  @Get('ngn/orders/:ref')
  orderStatus(@CurrentSession() s: SessionInfo, @Param('ref') ref: string) {
    return this.ngn.orderStatus(s.accountId, ref)
  }

  @Get('ngn/bills/catalog')
  catalog(@Query('category') category?: unknown) {
    const c = Array.isArray(category) ? category[0] : category
    return this.ngn.catalog(typeof c === 'string' ? c : '')
  }

  @Post('ngn/bills/orders')
  @HttpCode(200)
  billOrder(@Req() req: Request) {
    let b: unknown = {}
    try {
      b = JSON.parse(rawBody(req)?.toString('utf8') ?? '')
    } catch {
      /* an empty or broken body fails validation below */
    }
    return this.ngn.billOrder(b ?? {})
  }
}
