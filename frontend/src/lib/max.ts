/** Left behind by "Max", so there is still something for fees and the payment isn't refused for being a hair short. */
const KEEP: Record<string, number> = { XLM: 0.2, USDC: 0.05, SUI: 0.05, ETH: 0.0005 }

/** What "Max" puts in the amount box: the balance less what is kept, never below zero. */
export function maxSpend(balance: string, asset: string) {
  const keep = KEEP[asset]
  if (!keep) return balance
  // Whole stroops (7 places), so subtracting never leaves a float tail.
  const left = Math.max(0, Math.round(Number(balance) * 1e7) - Math.round(keep * 1e7))
  return String(left / 1e7)
}
