/**
 * KyberSwap: USDC to a network's own coin (ETH, POL, AVAX, MON) at the best price across that network's exchanges. Klyro asks for a price and for the call that makes the
 * swap; the person's own wallet makes it. Nothing it answers is trusted: the call is checked here and again on the phone
 * (checkKyberSwap), and the router reverts unless the wallet receives the minimum.
 * API: https://docs.kyberswap.com/kyberswap-solutions/kyberswap-aggregator
 */
import { checkKyberSwap, KYBER_NATIVE, KYBER_ROUTER, KYBER_USDC } from '@klyro/sdk/verify/evm'
import type { Address, Hex } from 'viem'
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'

/** Chain id, and KyberSwap's name for it in the path. */
const NAMES: Record<number, string> = { 1: 'ethereum', 10: 'optimism', 137: 'polygon', 143: 'monad', 8453: 'base', 42161: 'arbitrum', 43114: 'avalanche' }
/** The price may move this much between the review and the swap, in basis points. */
const SLIPPAGE = 50

export const kyberOn = (ctx: Ctx, chainId: number) => ctx.cfg.KYBERSWAP_ENABLED && !!NAMES[chainId] && !!KYBER_USDC[chainId]

async function ask<T>(ctx: Ctx, chainId: number, path: string, body?: unknown): Promise<T> {
  const r = await ctx
    .fetch(`https://aggregator-api.kyberswap.com/${NAMES[chainId]}/api/v1${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-client-id': 'klyro' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000) })
    .catch(() => null)
  const j = (await r?.json().catch(() => null)) as { code?: number; message?: string; data?: T } | null
  if (!r?.ok || !j?.data) {
    ctx.log.warn({ status: r?.status, message: j?.message, path: path.split('?')[0] }, 'kyberswap refused')
    throw unavailable('No exchange can make that swap right now. Try again shortly.', 'no_route')
  }
  return j.data
}

export interface KyberRoute {
  out: bigint
  gas: bigint
  summary: Record<string, unknown>
}

/** What `units` USDC (6 decimals) buys of the network's coin now. */
export async function kyberQuote(ctx: Ctx, chainId: number, units: bigint): Promise<KyberRoute> {
  const { routeSummary } = await ask<{ routeSummary: Record<string, unknown> & { amountIn: string; amountOut: string; gas: string } }>(ctx, chainId, `/routes?tokenIn=${KYBER_USDC[chainId]}&tokenOut=${KYBER_NATIVE}&amountIn=${units}`)
  return { out: BigInt(routeSummary.amountOut), gas: BigInt(routeSummary.gas), summary: routeSummary }
}

export const leastOf = (out: bigint) => (out * BigInt(10_000 - SLIPPAGE)) / 10_000n

/** The router call for a route, paid to `wallet`: at least `minOut`, or it reverts. */
export async function kyberCall(ctx: Ctx, chainId: number, route: KyberRoute, units: bigint, wallet: Address): Promise<{ data: Hex; gas: bigint; minOut: bigint }> {
  const b = await ask<{ data: Hex; gas: string; routerAddress: string; transactionValue?: string }>(ctx, chainId, '/route/build', { routeSummary: route.summary, sender: wallet, recipient: wallet, slippageTolerance: SLIPPAGE, deadline: Math.floor(Date.now() / 1000) + 600, source: 'klyro' })
  // Rounding may differ by a hair from KyberSwap's own minimum.
  const minOut = (leastOf(route.out) * 99_999n) / 100_000n
  if (b.routerAddress.toLowerCase() !== KYBER_ROUTER.toLowerCase() || BigInt(b.transactionValue ?? 0) !== 0n) throw unavailable('The exchange answered with something Klyro does not recognise. Nothing was sent.', 'no_route')
  checkKyberSwap({ chainId, data: b.data, amount: units, minOut, wallet })
  return { data: b.data, gas: BigInt(b.gas), minOut }
}
