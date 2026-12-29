/** Naira typed on a screen into the coin amount that is sent, and back. Always rounded down, so nothing asks for more than was typed. */

/** Decimals worth keeping for a coin at this price: one step is at most about ₦20. */
const MOST: Record<string, number> = { USD: 2, BTC: 8 }
export const decimalsFor = (per: number, symbol: string) => Math.min(MOST[symbol] ?? 6, Math.max(2, Math.ceil(Math.log10(per / 20))))

/** `naira` in the coin, as a plain decimal string. Empty when it is nothing, or less than the coin's smallest step. */
export function toCoin(naira: string, per: number, symbol: string): string {
  const n = Number(naira)
  if (!(n > 0) || !(per > 0) || !Number.isFinite(n)) return ''
  const dp = decimalsFor(per, symbol)
  // A hair is added so ₦3,000 at ₦1,500 is 2, not 1.99.
  const units = Math.floor((n / per) * 10 ** dp + 1e-6)
  return units > 0 ? (units / 10 ** dp).toFixed(dp).replace(/0+$/, '').replace(/\.$/, '') : ''
}

/** A coin amount in whole naira for an input, kobo when it is under ₦10. */
export function nairaOf(coin: string, per: number): string {
  const n = Number(coin) * per
  if (!(n > 0)) return ''
  return n >= 10 ? String(Math.floor(n + 1e-6)) : n.toFixed(2)
}

/** What the naira partner adds to the bank transfer of a purchase. */
export interface PartnerFee {
  ngn: number
  bps: number
}
/** The naira to transfer for `usdc` at `rate`, the partner's fee included, rounded up as the partner does. */
export const toTransfer = (usdc: number, rate: number, fee: PartnerFee) => Math.ceil(+(usdc * rate * (1 + fee.bps / 10_000) + fee.ngn).toFixed(4))
