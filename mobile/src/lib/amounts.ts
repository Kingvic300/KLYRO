/** Sums for the money screens. Whole base units (7 decimals) wherever an amount will be sent. */
import type { Asset, OnrampOptions } from './types'

const UNIT = 10_000_000n
export function units(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{0,7}))?$/.exec(s)
  if (!m) throw new Error(`bad amount ${s}`)
  return BigInt(m[1]!) * UNIT + BigInt((m[2] ?? '').padEnd(7, '0'))
}
export function fromUnits(u: bigint): string {
  const f = (u % UNIT).toString().padStart(7, '0').replace(/0+$/, '')
  return `${u / UNIT}${f ? `.${f}` : ''}`
}
export const safeUnits = (s: string | undefined) => {
  try {
    return units(s || '0')
  } catch {
    return 0n
  }
}

/** Left behind by "Max", for the network fee. The same as the web app's (frontend/src/lib/max.ts). */
const KEEP: Record<Asset, bigint> = { USDC: 500_000n, XLM: 2_000_000n }
export function maxSpend(balance: string | undefined, asset: Asset): string {
  const left = safeUnits(balance) - KEEP[asset]
  return left > 0n ? fromUnits(left) : '0'
}

/** What naira typed comes to in the coin that is sent, never more than was typed. */
export function nairaToCoin(ngn: string, ngnPerCoin: number | null, asset: Asset): string {
  const n = Number(ngn)
  if (!ngnPerCoin || !(n > 0)) return ''
  const places = asset === 'USDC' ? 2 : 4
  const v = Math.floor((n / ngnPerCoin) * 10 ** places + 1e-6) / 10 ** places
  return v > 0 ? v.toFixed(places).replace(/\.?0+$/, '') : ''
}

/** Klyro's cash-out fee in USDC. */
export const cashoutFee = (usdc: number, o: { feeBps: number; feeMinUsdc?: number }) => (o.feeBps ? Math.max((usdc * o.feeBps) / 10_000, o.feeMinUsdc ?? 0) : 0)

/** The largest naira cash-out this balance covers, fee included, in whole hundreds. */
export function maxCashout(usdc: number, o: { feeBps: number; feeMinUsdc?: number; rate: number | null }) {
  const spend = usdc - 0.05
  const most = Math.min(spend / (1 + o.feeBps / 10_000), spend - (o.feeMinUsdc ?? 0)) * (o.rate ?? 0)
  return Math.max(0, Math.floor(most / 100) * 100)
}

/** Buying: the dollars that arrive for this much naira, and Klyro's part. An estimate: the order says the exact amounts. */
export function buyEstimate(ngn: number, o: Pick<OnrampOptions, 'rate' | 'feeBps'>) {
  if (!o.rate || !(ngn > 0)) return null
  const usdc = Math.floor((ngn / o.rate) * 100) / 100
  const fee = (usdc * o.feeBps) / 10_000
  return { get: Math.max(0, usdc - fee), fee }
}

/** What the bank transfer for a purchase comes to, with the naira partner's own fee. The same sum as the web app's. */
export function toTransfer(ngn: number, o: Pick<OnrampOptions, 'rate' | 'partnerFee'>) {
  if (!o.rate || !o.partnerFee || !(ngn > 0)) return null
  const usdc = Math.floor((ngn / o.rate) * 100) / 100
  return Math.ceil(+(usdc * o.rate * (1 + o.partnerFee.bps / 10_000) + o.partnerFee.ngn).toFixed(4))
}

/** The dollars a bill costs, rounded up to a cent. */
export const billCost = (ngn: number, rate: number) => (ngn > 0 && rate ? (Math.ceil((ngn / rate) * 100) / 100).toFixed(2) : '')

/** Fees the signature allows that the server's summary left out, by coin. The review shows them, so nothing is signed unseen. */
export function unshownFees(signed: { asset: string; amount: string }[], shown: { asset: string; amount: string }[]) {
  const sum = (l: typeof signed, a: string) => l.filter((f) => f.asset === a).reduce((n, f) => n + units(f.amount), 0n)
  return [...new Set(signed.map((f) => f.asset))].flatMap((asset) => {
    const more = sum(signed, asset) - sum(shown, asset)
    return more > 0n ? [{ asset, amount: fromUnits(more) }] : []
  })
}
