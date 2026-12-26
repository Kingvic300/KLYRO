/** Prices for a network's own coin in USDC from Uniswap v3 on that network. Which pool to use; the wallet's operation does the swap. */
import { parseAbi } from 'viem'
import { EVM_DEX } from '@klyro/sdk/verify/evm'
import { publicClient, type EvmNet } from './evm-wallet'

const QUOTER = parseAbi(['function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)'])

/** The most USDC (6 decimals) one pool pays for `units` of the network's coin, or null when there is no pool that can. */
export async function quoteUsdc(n: EvmNet, units: bigint): Promise<{ tier: number; out: bigint } | null> {
  const dex = EVM_DEX[n.chain.id]
  if (!dex) return null
  const c = publicClient(n)
  const all = await Promise.all(
    dex.tiers.map((tier) =>
      c.simulateContract({ address: dex.quoter, abi: QUOTER, functionName: 'quoteExactInputSingle', args: [{ tokenIn: dex.wrapped, tokenOut: n.usdc, amountIn: units, fee: tier, sqrtPriceLimitX96: 0n }] }).then(
        (r) => ({ tier, out: r.result[0] }),
        () => null,
      ),
    ),
  )
  return all.reduce<{ tier: number; out: bigint } | null>((best, q) => (q && q.out > (best?.out ?? 0n) ? q : best), null)
}
