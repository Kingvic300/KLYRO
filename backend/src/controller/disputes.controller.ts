import { Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards, UseInterceptors } from '@nestjs/common'
import type { z } from 'zod'
import { BodyReader, StellarAddress, ZBody, type Reader } from '../decorators/params.decorator'
import { RateLimit, StaffGuard, StellarAuthGuard } from '../guards/auth.guards'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { DisputesService, answerSchema } from '../service/disputes.service'
import { staffOf } from '../service/admin/admin'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'

/** A wallet's own disputes. */
@Controller('v1/stellar/accounts/:address/disputes')
@UseGuards(StellarAuthGuard, RateLimit('st:disputes', 30, 60))
export class DisputesController {
  constructor(@Inject(DisputesService) private readonly svc: DisputesService) {}

  @Get()
  list(@StellarAddress() wallet: string) {
    return this.svc.list(wallet)
  }

  @Post()
  open(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.open(wallet, body)
  }
}

/** Staff answer disputes from the admin inbox. */
@Controller('v1/admin/disputes')
@UseGuards(StaffGuard)
@UseInterceptors(StaffAuditInterceptor)
export class AdminDisputesController {
  constructor(
    @Inject(DisputesService) private readonly svc: DisputesService,
    @InjectCtx() private readonly ctx: Ctx,
  ) {}

  @Post(':id/answer')
  @HttpCode(200)
  async answer(@Param('id') id: string, @ZBody(answerSchema) b: z.infer<typeof answerSchema>, @Headers('authorization') auth: string | undefined) {
    const who = await staffOf(this.ctx, auth)
    return this.svc.answer(id, b, `staff:${who?.email ?? 'unknown'}`)
  }
}
