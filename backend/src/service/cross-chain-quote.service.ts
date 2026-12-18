/**
 * What GNOT on Gno.land would give as USDC on Solana, from the bridge's own terms and a live exchange route. When either
 * half cannot run, it says which and why, and never guesses a price.
 */
import { Inject, Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { sendTerms } from '../gateway/gno-bridge-in'
import { SolanaSwapService } from './solana-swap.service'

const QUOTE_SECONDS = 30
/** Above this the pools are too thin: the person would lose it to the price moving. */
const MAX_IMPACT = 0.05
const gnot = (u: bigint) => `${(Number(u) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 })} GNOT`

@Injectable()
export class CrossChainQuoteService {
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(SolanaSwapService) private readonly swaps: SolanaSwapService,
  ) {}

  async quote(ugnot: bigint, slippageBps: number) {
    const [terms, route] = await Promise.all([sendTerms(this.ctx), this.swaps.quote(ugnot, slippageBps)])
    const blocks: { code: string; message: string }[] = []
    const block = (code: string, message: string) => void blocks.push({ code, message })
    if (terms.paused) block('bridge_paused', "Gno's bridge is not taking sends to Solana. Its guardians paused it, and only they can open it.")
    if (!route) block('no_route', 'No exchange on Solana trades GNOT for USDC right now.')
    else if (route.priceImpact > MAX_IMPACT) block('low_liquidity', `Too little GNOT trades on Solana: this amount would move the price ${(route.priceImpact * 100).toFixed(1)}%. Try less.`)
    if (ugnot < terms.minimum) block('amount_too_small', `The bridge takes at least ${gnot(terms.minimum)}.`)
    if (ugnot > terms.maximum) block('amount_too_large', `The bridge takes at most ${gnot(terms.maximum)} at a time.`)
    if (!this.ctx.cfg.GNO_BRIDGE_ENABLED || !this.ctx.cfg.GNO_SWAP_ENABLED) block('not_switched_on', 'Klyro has not switched this swap on yet.')
    return {
      ready: blocks.length === 0,
      blocks,
      ugnot: ugnot.toString(),
      bridge: { paused: terms.paused, fee: Number(terms.fee), minimum: Number(terms.minimum), maximum: Number(terms.maximum) },
      swap: route && { out: route.out.toString(), minOut: route.minOut.toString(), priceImpact: route.priceImpact, via: route.via },
      slippageBps,
      expiresAt: new Date(Date.now() + QUOTE_SECONDS * 1000).toISOString(),
    }
  }
}
