import { Controller, Get, Inject, Param, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { StellarAddress, Var, ZQuery } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { ConnectKeyGuard } from '../guards/connect-key.guard'
import type { DevApp } from '../service/connect/connect'
import { PaymentsService, paymentsList } from '../service/payments.service'

/** A signed-in wallet's payments: cash-outs, naira purchases, bills and bridges, one status each. */
@Controller('v1/stellar/accounts/:address/payments')
@UseGuards(StellarAuthGuard)
export class WalletPaymentsController {
  constructor(@Inject(PaymentsService) private readonly svc: PaymentsService) {}

  @Get()
  list(@StellarAddress() wallet: string, @ZQuery(paymentsList) q: z.infer<typeof paymentsList>) {
    return this.svc.list({ address: wallet }, q)
  }

  @Get(':id')
  get(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.svc.get({ address: wallet }, id)
  }
}

/** An app's payments, with its server key: the ones it created through Connect. */
@Controller('v1/connect/payments')
@UseGuards(ConnectKeyGuard)
export class ConnectPaymentsController {
  constructor(@Inject(PaymentsService) private readonly svc: PaymentsService) {}

  @Get()
  list(@Var('devApp') app: DevApp, @ZQuery(paymentsList) q: z.infer<typeof paymentsList>) {
    return this.svc.list({ appId: app.id }, q)
  }

  @Get(':id')
  get(@Var('devApp') app: DevApp, @Param('id') id: string) {
    return this.svc.get({ appId: app.id }, id)
  }
}
