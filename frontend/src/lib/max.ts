/** Left behind by "Max", so there is still something for fees and the payment isn't refused for being a hair short. */
const KEEP: Record<string, number> = { XLM: 0.2, USDC: 0.05, USDT: 0.05, SUI: 0.05, ETH: 0.0005 }

/**
 * Networks whose fee is bigger than that: Starknet's is a few cents in USDC, and Ethereum's gas can be a few dollars.
 * Rough on purpose. The review always has the exact fee and says how much you can send if it is short.
 */
const KEEP_ON: Record<string, Record<string, number>> = {
  starknet: { USDC: 0.25, ETH: 0.0002, STRK: 1 },
  ethereum: { USDC: 3, USDT: 3, ETH: 0.002 },
  base: { USDC: 0.25, USDT: 0.25, ETH: 0.0002 },
  arbitrum: { USDC: 0.25, USDT: 0.25, ETH: 0.0002 },
  optimism: { USDC: 0.25, USDT: 0.25, ETH: 0.0002 },
  monad: { USDC: 0.25, USDT: 0.25, MON: 2 },
  injective: { USDC: 0.05, INJ: 0.01 },
  // Its fee is paid in SOL, so every dollar can go.
  sol: { USDC: 0, USDT: 0, SOL: 0.002 },
}

/** Networks whose fee is paid in their own coin whatever is sent, as the server says: all of any other coin can go. */
let userGas = new Set<string>()
export const setUserGas = (ids: string[]) => void (userGas = new Set(ids))

/** What "Max" puts in the amount box: the balance less what is kept, never below zero. */
export function maxSpend(balance: string, asset: string, where?: string) {
  if (where && userGas.has(where) && (asset === 'USDC' || asset === 'USDT')) return balance
  const keep = (where && KEEP_ON[where]?.[asset]) ?? KEEP[asset]
  if (!keep) return balance
  // Whole stroops (7 places), so subtracting never leaves a float tail.
  const left = Math.max(0, Math.round(Number(balance) * 1e7) - Math.round(keep * 1e7))
  return String(left / 1e7)
}
