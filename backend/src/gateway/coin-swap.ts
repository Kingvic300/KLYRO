/**
 * USDC that Klyro's relayer holds for someone on an EVM network, into that network's own coin: LI.FI on Injective, KyberSwap
 * everywhere else. One place decides which, so the code that moves the money (service/cctp/) need not know.
 */
import { KYBER_ROUTER } from '@klyro/sdk/verify/evm'
import type { Address, Hex } from 'viem'
import type { Ctx } from '../configuration/context'
import { bad, unavailable } from '../exception/errors'
import { fairRoute, kyberCallFor, kyberOn, kyberQuote } from './kyber'
import { INJECTIVE_ID, LIFI_LEAST, LIFI_ROUTER, lifiCall, lifiOn, lifiPrice } from './lifi'
import { usdPrice } from './market'

export const coinSwapOn = (ctx: Ctx, chainId: number) => (chainId === INJECTIVE_ID ? lifiOn(ctx, chainId) : kyberOn(ctx, chainId))
/** The exchange's name, for the screen. */
export const exchangeOn = (chainId: number) => (chainId === INJECTIVE_ID ? 'LI.FI' : 'KyberSwap')
/** The least USDC (6 decimals) a swap there takes. */
export const leastSwap = (chainId: number) => (chainId === INJECTIVE_ID ? LIFI_LEAST : 500_000n)

/** The price now, refused when it is more than 3% below the market. `asker` is Klyro's own address there. */
export async function fairCoinPrice(ctx: Ctx, chain: { id: number; name: string; gecko: string }, units: bigint, asker: string): Promise<{ out: bigint; gas: bigint }> {
  if (chain.id !== INJECTIVE_ID) return fairRoute(ctx, chain, units)
  if (units < LIFI_LEAST) throw bad(`Swap at least ${Number(LIFI_LEAST) / 1e6} USDC into INJ.`, 'too_small')
  const [p, usd] = await Promise.all([lifiPrice(ctx, 'toInj', units, asker), usdPrice(ctx, chain.gecko)])
  if (usd === null) throw unavailable('Prices are unavailable, so this swap cannot be checked. Try again in a minute.', 'no_price')
  if ((Number(p.out) / 1e18) * usd < (Number(units) / 1e6) * 0.97) throw unavailable(`The price on ${chain.name} is more than 3% below the market right now.`, 'poor_price')
  return p
}

/** The call that swaps exactly `units` and pays `to` at least `least`, or null when the price now can't. `key` names the transfer. */
export async function coinSwapCall(ctx: Ctx, chainId: number, units: bigint, p: { from: Address; to: Address; least: bigint; key: string }): Promise<{ to: Address; data: Hex } | null> {
  if (chainId === INJECTIVE_ID) {
    const c = await lifiCall(ctx, 'toInj', units, p)
    return c && { to: LIFI_ROUTER, data: c.data }
  }
  const data = await kyberCallFor(ctx, chainId, await kyberQuote(ctx, chainId, units), units, p)
  return data && { to: KYBER_ROUTER, data }
}
