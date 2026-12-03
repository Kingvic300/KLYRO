import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { z } from 'zod'
import type { Ctx, SessionInfo } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { vars } from '../utils/request'
import { ApiError } from '../exception/errors'
import { createOrder, customerStatus, ensureCustomer, guard, liveAdapter, quote, rate, requery, verifyNin, type LinqAdapter } from '../gateway/ngn'
import type { bankSchema, customerSchema, Kind, orderSchema } from '../dtos/ngn.dto'

/** The live naira rail (Linq). Mainnet only, and only when explicitly enabled with a verified adapter. */
@Injectable()
export class NgnService {
  readonly adapter: LinqAdapter | null
  constructor(@InjectCtx() private readonly ctx: Ctx) {
    this.adapter = liveAdapter(ctx)
  }

  /** Throws unless this network can serve naira right now. */
  check(network: string) {
    guard(this.ctx, network, this.adapter)
  }

  customer(s: SessionInfo, b: z.infer<typeof customerSchema>) {
    return ensureCustomer(this.ctx, this.adapter!, s.accountId, b)
  }
  me(s: SessionInfo) {
    return customerStatus(this.ctx, s.accountId)
  }
  verify(s: SessionInfo, nin: string) {
    return verifyNin(this.ctx, this.adapter!, s.accountId, nin)
  }
  async quote(s: SessionInfo, kind: Kind, amount: string | undefined) {
    if (amount === undefined) return rate(this.adapter!, kind)
    return quote(this.ctx, this.adapter!, s.accountId, kind, BigInt(amount))
  }
  /** 201 for a new order, 200 when the idempotency key repeats one. */
  async order(s: SessionInfo, kind: Kind, b: z.infer<typeof orderSchema>) {
    const out = await createOrder(this.ctx, this.adapter!, { accountId: s.accountId, vault: s.vault, usdcMint: this.ctx.chains[s.network]!.net.usdcMint!, kind, quoteId: b.quoteId, idempotencyKey: b.idempotencyKey, bank: b.bankCode && b.accountNumber ? { bankCode: b.bankCode, accountNumber: b.accountNumber } : undefined })
    return { status: out.replay ? 200 : 201, body: { orderRef: out.order.our_ref, status: out.order.status, settlementAddress: out.order.settlement_address, payIn: 'payIn' in out ? out.payIn : undefined } }
  }
  verifyBank(b: z.infer<typeof bankSchema>) {
    return this.adapter!.verifyBank(b.bankCode, b.accountNumber)
  }
  async orderStatus(s: SessionInfo, ref: string) {
    const o = await requery(this.ctx, this.adapter!, ref)
    if (Number(o.account_id) !== s.accountId) throw new ApiError(404, 'order_not_found', 'No such order.')
    return { orderRef: o.our_ref, status: o.status, amountUsdc: o.amount_usdc, amountNgnKobo: o.amount_ngn }
  }
}

/** Runs before the session check: naira routes answer "not available" the same way, signed in or not. */
@Injectable()
export class NgnAvailableGuard implements CanActivate {
  constructor(@Inject(NgnService) private readonly ngn: NgnService) {}
  canActivate(h: ExecutionContext) {
    this.ngn.check(vars(h.switchToHttp().getRequest()).get('network') as string)
    return true
  }
}
