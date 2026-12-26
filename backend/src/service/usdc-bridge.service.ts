/** /v1/bridge: moving USDC between chains from any wallet. Public, needs no key, stores nothing. The rules are in usdc-bridge/bridge.ts. */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { assertBridgeOn, bridgeRoutes, bridgeStatus, claimStep, prepareBridge, quoteBridge, quoteField, transferField } from './usdc-bridge/bridge'

@Injectable()
export class UsdcBridgeService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async routes() {
    assertBridgeOn(this.ctx)
    return { routes: await bridgeRoutes(this.ctx) }
  }
  async quote(body: Reader) {
    return { quote: await quoteBridge(this.ctx, body(quoteField)) }
  }
  async prepare(body: Reader) {
    return { transfer: await prepareBridge(this.ctx, body(transferField)) }
  }
  async status(from: string, txHash: string) {
    return { status: await bridgeStatus(this.ctx, from.toLowerCase(), txHash) }
  }
  async claim(from: string, txHash: string, body: Reader) {
    return { step: await claimStep(this.ctx, from.toLowerCase(), txHash, body(z.object({ payer: z.string().trim().max(80).optional() })).payer) }
  }
}
