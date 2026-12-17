/** The deposit address and memo of a wallet. Matching and forwarding deposits is in stellar/deposits.ts. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'
import { depositFor } from './stellar/deposits'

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
