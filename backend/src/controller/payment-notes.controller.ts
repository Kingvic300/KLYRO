/** /v1/stellar/accounts/:address/notes: the signed-in wallet's own notes and tags on its payments. */
import { Controller, Delete, Get, HttpCode, Inject, Param, Put, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { StellarAddress, ZBody } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { PaymentNotesService, notePut } from '../service/payment-notes.service'

@Controller('v1/stellar/accounts/:address/notes')
@UseGuards(StellarAuthGuard, RateLimit('st:notes', 240, 3600, 'wallet'))
export class PaymentNotesController {
  constructor(@Inject(PaymentNotesService) private readonly svc: PaymentNotesService) {}

  @Get()
  list(@StellarAddress() wallet: string) {
    return this.svc.list(wallet)
  }

  @Put(':id')
  put(@StellarAddress() wallet: string, @Param('id') id: string, @ZBody(notePut) b: z.infer<typeof notePut>) {
    return this.svc.put(wallet, id, b)
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.svc.remove(wallet, id)
  }
}
