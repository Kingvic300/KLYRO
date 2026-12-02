/**
 * What a wallet is worth: every asset priced in US dollars, then in naira. Prices and the naira
 * rate are shared across the app and refreshed at most once a minute.
 */
import { useEffect, useState } from 'react'
import { COINGECKO, market } from './stellar'
import { API_URL } from './api'

type Prices = Record<string, { usd: number; usd_24h_change?: number }>
let prices: { at: number; ids: string; p: Promise<Prices> } | null = null
let ngn: { at: number; p: Promise<{ rate: number; source: 'linq' | 'market' }> } | null = null
const FRESH = 60_000

function loadPrices(ids: string[]) {
  const key = [...ids].sort().join(',')
  if (!prices || prices.ids !== key || Date.now() - prices.at > FRESH) {
    const p = market.prices(ids)
    prices = { at: Date.now(), ids: key, p }
    p.catch(() => (prices = null))
  }
  return prices.p
}
function loadNgn() {
  if (!ngn || Date.now() - ngn.at > FRESH) {
    const p = !API_URL ? Promise.reject(new Error('no server')) : fetch(`${API_URL.replace(/\/$/, '')}/v1/market/ngn`, { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`rate ${r.status}`))))
    ngn = { at: Date.now(), p }
    p.catch(() => (ngn = null))
  }
  return ngn.p
}

/** Naira per dollar (null until known). */
export function useNgnRate() {
  const [rate, setRate] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    loadNgn().then((r) => live && setRate(r.rate), () => {})
    return () => {
      live = false
    }
  }, [])
  return rate
}

export interface Worth {
  /** Per asset: amount, dollar price and value, 24h change. */
  rows: { symbol: string; amount: number; price: number | null; usd: number | null; change: number }[]
  usd: number | null
  ngn: number | null
  rate: number | null
  /** Dollar change over 24 hours. */
  dayUsd: number
}

/** Values holdings ({ XLM: 12.3, USDC: 40 }). USDC counts as one dollar even before prices load. */
export function useWorth(holdings: Record<string, number | string> | null | undefined): Worth {
  const rate = useNgnRate()
  const symbols = Object.keys(holdings ?? {}).filter((s) => COINGECKO[s])
  const [p, setP] = useState<Prices>({})
  useEffect(() => {
    if (!symbols.length) return
    let live = true
    let tries = 0
    const go = () => loadPrices(symbols.map((s) => COINGECKO[s])).then((x) => live && setP(x), () => live && ++tries < 3 && setTimeout(go, 4000 * tries))
    go()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols.join()])
  if (!holdings) return { rows: [], usd: null, ngn: null, rate, dayUsd: 0 }
  const rows = Object.entries(holdings).map(([symbol, a]) => {
    const amount = Number(a) || 0
    const q = p[COINGECKO[symbol] ?? '']
    const price = q?.usd ?? (symbol === 'USDC' ? 1 : null)
    return { symbol, amount, price, usd: price === null ? null : amount * price, change: q?.usd_24h_change ?? 0 }
  })
  // Unpriced assets with a balance leave the total unknown rather than wrong.
  const known = rows.every((r) => r.usd !== null || r.amount === 0)
  const usd = known ? rows.reduce((s, r) => s + (r.usd ?? 0), 0) : null
  const dayUsd = rows.reduce((s, r) => s + (r.usd ? r.usd - r.usd / (1 + r.change / 100) : 0), 0)
  return { rows, usd, ngn: usd === null || rate === null ? null : usd * rate, rate, dayUsd }
}

export const fmtNgn = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
