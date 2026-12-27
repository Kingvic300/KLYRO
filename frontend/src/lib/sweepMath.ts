/** The sums behind "Move all to USDC": whole base units only, so nothing is lost to rounding and nothing is over-spent. */

/** Base units as a plain decimal string, cut (never rounded up) to `places`. */
export function fmtUnits(units: bigint, decimals: number, places = decimals): string {
  if (units <= 0n) return '0'
  const cut = decimals > places ? units - (units % 10n ** BigInt(decimals - places)) : units
  const s = cut.toString().padStart(decimals + 1, '0')
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, '') : ''
  return s.slice(0, s.length - decimals) + (frac ? `.${frac}` : '')
}

/**
 * What to send so that it and its fee use the whole balance. The fee is priced again when the send is reviewed, so 2% of
 * the fee is left for it to move: under a tenth of a cent.
 */
export const allBut = (balance: bigint, fee: bigint) => balance - fee - (fee * 2n + 99n) / 100n
