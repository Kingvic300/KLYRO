/**
 * Exact decimal arithmetic for money, on bigint (18 decimal places). Floats are never added or multiplied here: a price
 * arrives as a number once, is turned into a decimal string, and everything after that is integer maths.
 */
const SCALE = 18
const ONE = 10n ** BigInt(SCALE)

/** A JSON number as a plain decimal string, without exponent notation (CoinGecko sends 2.9e-7 for tiny prices). */
export function plain(n: number | string): string {
  if (typeof n === 'string') {
    if (!/e/i.test(n)) return n
    n = Number(n)
  }
  if (!Number.isFinite(n)) throw new Error('not a finite number')
  return n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: SCALE })
}

export function toScaled(s: string): bigint {
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(plain(s).trim())
  if (!m) throw new Error(`not a decimal: ${s}`)
  const frac = (m[3] ?? '').slice(0, SCALE).padEnd(SCALE, '0')
  const v = BigInt(m[2]! + frac)
  return m[1] ? -v : v
}

export function fromScaled(v: bigint, places = SCALE): string {
  const neg = v < 0n
  const abs = neg ? -v : v
  // Truncate to the places asked for: money is shown, not rounded up.
  const cut = abs / 10n ** BigInt(SCALE - places)
  const digits = cut.toString().padStart(places + 1, '0')
  const int = digits.slice(0, digits.length - places)
  const frac = digits.slice(digits.length - places).replace(/0+$/, '')
  return `${neg && cut !== 0n ? '-' : ''}${int}${frac ? '.' + frac : ''}`
}

export const mulDec = (a: string, b: string, places = 8) => fromScaled((toScaled(a) * toScaled(b)) / ONE, places)
export const addDec = (a: string, b: string, places = 8) => fromScaled(toScaled(a) + toScaled(b), places)
export const subDec = (a: string, b: string, places = 8) => fromScaled(toScaled(a) - toScaled(b), places)
export const cmpDec = (a: string, b: string) => (toScaled(a) < toScaled(b) ? -1 : toScaled(a) > toScaled(b) ? 1 : 0)

/** `part` as a percentage of `total`, to two places ("12.34"). Zero when the total is zero. */
export function pctDec(part: string, total: string, places = 2): string {
  const t = toScaled(total)
  if (t === 0n) return '0'
  return fromScaled((toScaled(part) * 100n * ONE) / t, places)
}

/** A raw integer amount (wei, stroops, lamports) as a decimal string. */
export function fromUnits(raw: bigint, decimals: number): string {
  return fromScaled(raw * 10n ** BigInt(SCALE - decimals))
}
