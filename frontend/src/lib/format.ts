/**
 * Every money figure goes through these, so separators, decimals and short forms read the same
 * on every screen. Naira uses the Nigerian locale; token amounts trim trailing zeros.
 */
const ngn2 = new Intl.NumberFormat('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const ngn0 = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 })
const ngnShort = new Intl.NumberFormat('en-NG', { notation: 'compact', maximumFractionDigits: 1 })
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const tokenFmt = (max: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: max })
const tokenCache = new Map<number, Intl.NumberFormat>()

/** "₦12,345.60" */
export const ngn = (n: number) => `${n < 0 ? '−' : ''}₦${ngn2.format(Math.abs(n))}`
/** "₦12,346" */
export const ngnWhole = (n: number) => `${n < 0 ? '−' : ''}₦${ngn0.format(Math.abs(n))}`
/** "₦1.2M", "₦850K"; small amounts stay whole. */
export const ngnCompact = (n: number) => (Math.abs(n) < 100_000 ? ngnWhole(n) : `${n < 0 ? '−' : ''}₦${ngnShort.format(Math.abs(n))}`)
/** "$12.30" */
export const usd = (n: number) => usd2.format(n)
/** Naira split for display: whole part and kobo. */
export const ngnParts = (n: number) => ngn2.format(Math.abs(n)).split('.') as [string, string]
/** "12.5 USDC", "0.0012 XLM": up to `max` decimals, no trailing zeros. */
export function token(n: number, symbol?: string, max = symbol === 'XLM' ? 4 : 2) {
  let f = tokenCache.get(max)
  if (!f) tokenCache.set(max, (f = tokenFmt(max)))
  return symbol ? `${f.format(n)} ${symbol}` : f.format(n)
}
