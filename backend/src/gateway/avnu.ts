/**
 * AVNU, the swap aggregator Klyro uses on Starknet. It quotes a route and builds the calls; Klyro
 * accepts only an approval of exactly the amount sold to AVNU's exchange, followed by one call to that
 * exchange. Anything else is refused, so a compromised API can't make the wallet sign other calls.
 */
import type { Ctx } from '../configuration/context'
import { ApiError, unavailable } from '../exception/errors'
import { normalize, selector, type SnCall } from './starknet'

const API = { sepolia: 'https://sepolia.api.avnu.fi', mainnet: 'https://starknet.api.avnu.fi' }
const EXCHANGE = { sepolia: '0x02c56e8b00dbe2a71e57472685378fc8988bba947e9a99b26a00fade2b4fe7c2', mainnet: '0x04270219d365d6b017231b52e92b3fb5d7c8378b05e9abc97724537a80e93b0f' }

export const swapApi = (ctx: Ctx, net: 'sepolia' | 'mainnet') => (ctx.cfg.STARKNET_SWAP_API ?? API[net]).replace(/\/$/, '')
export const swapExchange = (ctx: Ctx, net: 'sepolia' | 'mainnet') => normalize(ctx.cfg.STARKNET_SWAP_EXCHANGE ?? EXCHANGE[net])

async function avnu<T>(ctx: Ctx, url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let r: Response
  try {
    r = await ctx.fetch(url, { method: init?.method ?? 'GET', headers: { 'content-type': 'application/json' }, body: init?.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(20_000) })
  } catch {
    throw unavailable('Swaps are not answering. Try again shortly.', 'swap_unavailable')
  }
  const j = (await r.json().catch(() => null)) as (T & { messages?: string[] }) | null
  if (!r.ok || !j) throw new ApiError(r.status >= 500 ? 503 : 422, 'swap_refused', `No swap for that right now${j?.messages?.[0] ? `: ${j.messages[0]}` : '.'}`)
  return j
}

export interface SwapQuote {
  quoteId: string
  sellAmount: bigint
  buyAmount: bigint
}

/** The best route for selling `sellAmount` (base units) of `sell` for `buy`, by `taker`. */
export async function swapQuote(ctx: Ctx, net: 'sepolia' | 'mainnet', sell: string, buy: string, sellAmount: bigint, taker: string): Promise<SwapQuote> {
  const q = new URLSearchParams({ sellTokenAddress: sell, buyTokenAddress: buy, sellAmount: '0x' + sellAmount.toString(16), takerAddress: taker, size: '1' })
  const list = await avnu<{ quoteId: string; sellAmount: string; buyAmount: string }[]>(ctx, `${swapApi(ctx, net)}/swap/v2/quotes?${q}`)
  const best = list[0]
  if (!best) throw new ApiError(422, 'swap_refused', 'No route for that swap right now.')
  return { quoteId: best.quoteId, sellAmount: BigInt(best.sellAmount), buyAmount: BigInt(best.buyAmount) }
}

/**
 * The calls for a quote, checked: approve(exchange, sellAmount) on the sold token, then one call to
 * the exchange. `slippage` is a fraction (0.01 = 1%): the exchange refuses less than that.
 */
export async function swapCalls(ctx: Ctx, net: 'sepolia' | 'mainnet', quoteId: string, taker: string, sell: string, sellAmount: bigint, slippage: number): Promise<SnCall[]> {
  const b = await avnu<{ calls: { contractAddress: string; entrypoint: string; calldata: string[] }[] }>(ctx, `${swapApi(ctx, net)}/swap/v2/build`, { method: 'POST', body: { quoteId, takerAddress: taker, slippage, includeApprove: true } })
  const exchange = swapExchange(ctx, net)
  const calls = b.calls ?? []
  const [approve, swap] = calls
  const ok =
    calls.length === 2 &&
    normalize(approve.contractAddress) === normalize(sell) &&
    approve.entrypoint === 'approve' &&
    normalize(approve.calldata[0] ?? '0x0') === exchange &&
    BigInt(approve.calldata[1] ?? 0) + (BigInt(approve.calldata[2] ?? 0) << 128n) === sellAmount &&
    normalize(swap.contractAddress) === exchange
  if (!ok) throw unavailable('The swap route came back in a form Klyro does not sign.', 'swap_unavailable')
  return calls.map((c) => ({ to: normalize(c.contractAddress), selector: selector(c.entrypoint), calldata: c.calldata.map((x) => '0x' + BigInt(x).toString(16)) }))
}
