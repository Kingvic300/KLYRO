import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../../common/ctx'
import type { Ctx } from '../../context'
import { unavailable } from '../../lib/errors'
import { depositFor } from '../../stellar/deposits'

@Injectable()
export class DepositsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Where to send XLM or USDC from an exchange or any wallet: the G address and this wallet's memo. */
  async getAccountsByAddressDeposit(wallet: string) {
    const ctx = this.ctx
    const d = await depositFor(ctx, wallet)
    if (!d) throw unavailable('Deposits by address and memo are not set up on this deployment.', 'deposit_off')
    return (d)
  }
}
