/**
 * KyberSwap: USDC to a network's own coin (ETH, POL, AVAX, MON) at the best price across that network's exchanges. Klyro asks for a price and for the call that makes the
 * swap; the person's own wallet makes it. Nothing it answers is trusted: the call is checked here and again on the phone
 * (checkKyberSwap), and the router reverts unless the wallet receives the minimum.
 * API: https://docs.kyberswap.com/kyberswap-solutions/kyberswap-aggregator
 */
import { checkKyberSwap, KYBER_NATIVE, KYBER_ROUTER, KYBER_USDC } from '@klyro/sdk/verify/evm'
import type { Address, Hex } from 'viem'
import type { Ctx } from '../configuration/context'
import { bad, unavailable } from '../exception/errors'
import { usdPrice } from './market'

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

/** The price now, refused when it is well below the market (`coin` by its CoinGecko id). */
export async function fairRoute(ctx: Ctx, chain: { id: number; name: string; gecko: string }, units: bigint): Promise<KyberRoute> {
  if (!kyberOn(ctx, chain.id)) throw unavailable(`Swapping USDC on ${chain.name} is not switched on.`, 'no_route')
  if (units < 500_000n) throw bad('Swap at least 1 USDC.', 'too_small')
  const [route, usd] = await Promise.all([kyberQuote(ctx, chain.id, units), usdPrice(ctx, chain.gecko)])
  if (usd === null) throw unavailable('Prices are unavailable, so this swap cannot be checked. Try again in a minute.', 'no_price')
  if ((Number(route.out) / 1e18) * usd < (Number(units) / 1e6) * 0.97) throw unavailable(`The price on ${chain.name} is more than 3% below the market right now.`, 'poor_price')
  return route
}

/**
 * The router call Klyro's relayer makes with USDC it holds for someone: it pays `to` directly, at least `least`, or it reverts.
 * Null when the price now can't meet `least`.
 */
export async function kyberCallFor(ctx: Ctx, chainId: number, route: KyberRoute, units: bigint, p: { from: Address; to: Address; least: bigint }): Promise<Hex | null> {
  if (route.out < p.least) return null
  const room = Number(((route.out - p.least) * 10_000n) / route.out)
  const b = await ask<{ data: Hex; routerAddress: string; transactionValue?: string }>(ctx, chainId, '/route/build', { routeSummary: route.summary, sender: p.from, recipient: p.to, slippageTolerance: Math.min(SLIPPAGE, room), deadline: Math.floor(Date.now() / 1000) + 300, source: 'klyro' })
  if (b.routerAddress.toLowerCase() !== KYBER_ROUTER.toLowerCase() || BigInt(b.transactionValue ?? 0) !== 0n) throw unavailable('The exchange answered with something Klyro does not recognise. Nothing was sent.', 'no_route')
  checkKyberSwap({ chainId, data: b.data, amount: units, minOut: p.least, wallet: p.to })
  return b.data
}

/** The router call for a route, paid to `wallet`: at least `minOut`, or it reverts. */
export async function kyberCall(ctx: Ctx, chainId: number, route: KyberRoute, units: bigint, wallet: Address): Promise<{ data: Hex; gas: bigint; minOut: bigint }> {
  const b = await ask<{ data: Hex; gas: string; routerAddress: string; transactionValue?: string }>(ctx, chainId, '/route/build', { routeSummary: route.summary, sender: wallet, recipient: wallet, slippageTolerance: SLIPPAGE, deadline: Math.floor(Date.now() / 1000) + 600, source: 'klyro' })
  // Rounding may differ by a hair from KyberSwap's own minimum.
  const minOut = (leastOf(route.out) * 99_999n) / 100_000n
  if (b.routerAddress.toLowerCase() !== KYBER_ROUTER.toLowerCase() || BigInt(b.transactionValue ?? 0) !== 0n) throw unavailable('The exchange answered with something Klyro does not recognise. Nothing was sent.', 'no_route')
  checkKyberSwap({ chainId, data: b.data, amount: units, minOut, wallet })
  return { data: b.data, gas: BigInt(b.gas), minOut }
}
