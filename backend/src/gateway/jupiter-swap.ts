/**
 * Swaps on Solana through Jupiter. `SwapProvider` is all the rest of Klyro knows about it, so another aggregator can
 * take its place. Nothing here is trusted blindly: solana-swap.service.ts tries every transaction before it is signed.
 */
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'

export interface SwapRoute {
  out: bigint
  minOut: bigint
  /** 0.01 is 1%. */
  priceImpact: number
  via: string[]
  raw: unknown
}
export interface SwapProvider {
  /** The best route now, or null when this pair cannot be traded. */
  quote(ctx: Ctx, i: { from: string; to: string; amount: bigint; slippageBps: number }): Promise<SwapRoute | null>
  /** An unsigned transaction for `owner`, base64. */
  build(ctx: Ctx, route: SwapRoute, owner: string): Promise<{ raw: string; lastHeight: number }>
}

/** The most a swap may add for priority, in lamports. The person's Solana wallet pays it. */
export const MAX_PRIORITY = 1_000_000
const NO_ROUTE = /TOKEN_NOT_TRADABLE|NO_ROUTES_FOUND|COULD_NOT_FIND_ANY_ROUTE|CANNOT_COMPUTE_OTHER_AMOUNT_THRESHOLD|ROUTE_PLAN_DOES_NOT_CONSUME_ALL_THE_AMOUNT/
const down = () => unavailable('The Solana exchange did not answer. Try again in a moment.', 'swap_unavailable')
const whole = (v: unknown) => typeof v === 'string' && /^\d{1,20}$/.test(v)

export const jupiter: SwapProvider = {
  async quote(ctx, i) {
    const q = new URLSearchParams({ inputMint: i.from, outputMint: i.to, amount: i.amount.toString(), slippageBps: String(i.slippageBps), swapMode: 'ExactIn' })
    const r = await ctx.fetch(`${ctx.cfg.JUPITER_SWAP_URL}/quote?${q}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
    const j = (await r?.json().catch(() => null)) as { errorCode?: string; inputMint?: string; outputMint?: string; inAmount?: string; outAmount?: string; otherAmountThreshold?: string; priceImpactPct?: string; routePlan?: { swapInfo?: { label?: string } }[] } | null
    if (!r || !j) throw down()
    if (!r.ok) {
      if (NO_ROUTE.test(j.errorCode ?? '')) return null
      throw down()
    }
    const impact = Number(j.priceImpactPct)
    if (j.inputMint !== i.from || j.outputMint !== i.to || j.inAmount !== i.amount.toString() || !whole(j.outAmount) || !whole(j.otherAmountThreshold) || !Number.isFinite(impact)) throw down()
    return { out: BigInt(j.outAmount!), minOut: BigInt(j.otherAmountThreshold!), priceImpact: Math.abs(impact), via: [...new Set((j.routePlan ?? []).flatMap((p) => p.swapInfo?.label ?? []))], raw: j }
  },
  async build(ctx, route, owner) {
    const body = { quoteResponse: route.raw, userPublicKey: owner, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: MAX_PRIORITY, priorityLevel: 'high' } } }
    const r = await ctx.fetch(`${ctx.cfg.JUPITER_SWAP_URL}/swap`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) }).catch(() => null)
    const j = r?.ok ? ((await r.json().catch(() => null)) as { swapTransaction?: string; lastValidBlockHeight?: number } | null) : null
    if (!j?.swapTransaction || !Number.isSafeInteger(j.lastValidBlockHeight)) throw down()
    return { raw: j.swapTransaction, lastHeight: j.lastValidBlockHeight! }
  },
}
