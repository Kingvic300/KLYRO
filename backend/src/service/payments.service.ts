import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'
import { getPayment, listPayments, type Owner } from './payments/payments'

export const paymentsList = z.object({
  status: z.enum(['created', 'processing', 'source_confirmed', 'awaiting_destination', 'completed', 'refunded', 'failed', 'expired', 'requires_attention']).optional(),
  kind: z.enum(['cash_out', 'buy', 'bill', 'bridge', 'cross_chain', 'receive_crypto']).optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})

/** Payments, one record per payment (src/service/payments): for a signed-in wallet or a developer app. */
@Injectable()
export class PaymentsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  list(owner: Owner, q: z.infer<typeof paymentsList>) {
    return listPayments(this.ctx, owner, q)
  }

  async get(owner: Owner, id: string) {
    const p = await getPayment(this.ctx, owner, id)
    if (!p) throw notFound()
    return { payment: p }
  }
}
