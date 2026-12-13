import { Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards, UseInterceptors } from '@nestjs/common'
import type { z } from 'zod'
import { BodyReader, StellarAddress, ZBody, type Reader } from '../decorators/params.decorator'
import { RateLimit, StaffGuard, StellarAuthGuard } from '../guards/auth.guards'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { SupportService, closeSchema, replySchema } from '../service/support.service'
import { staffOf } from '../service/admin/admin'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'

/** A wallet's own conversations with support. */
@Controller('v1/stellar/accounts/:address/support')
@UseGuards(StellarAuthGuard, RateLimit('st:support', 60, 60))
export class SupportController {
  constructor(@Inject(SupportService) private readonly svc: SupportService) {}

  @Get()
  list(@StellarAddress() wallet: string) {
    return this.svc.list(wallet)
  }

  @Get(':id')
  read(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.svc.read(wallet, id)
  }

  @Post()
  open(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.open(wallet, body)
  }

  @Post(':id/messages')
  @HttpCode(200)
  write(@StellarAddress() wallet: string, @Param('id') id: string, @BodyReader() body: Reader) {
    return this.svc.write(wallet, id, body)
  }
}

@Controller('v1/admin/support')
@UseGuards(StaffGuard)
@UseInterceptors(StaffAuditInterceptor)
export class AdminSupportController {
  constructor(
    @Inject(SupportService) private readonly svc: SupportService,
    @InjectCtx() private readonly ctx: Ctx,
  ) {}

  @Get(':id')
  read(@Param('id') id: string) {
    return this.svc.staffRead(id)
  }

  @Post(':id/reply')
  @HttpCode(200)
  async reply(@Param('id') id: string, @ZBody(replySchema) b: z.infer<typeof replySchema>, @Headers('authorization') auth: string | undefined) {
    return this.svc.reply(id, b.message, (await staffOf(this.ctx, auth))!.email)
  }

  @Post(':id/close')
  @HttpCode(200)
  close(@Param('id') id: string, @ZBody(closeSchema) b: z.infer<typeof closeSchema>) {
    return this.svc.close(id, b.closed)
  }
}
