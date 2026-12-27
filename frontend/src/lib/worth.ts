/**
 * What a wallet is worth: every asset priced in US dollars, then in naira. Prices and the naira
 * rate are one live snapshot shared by every screen (so the sidebar and Home always agree), and
 * refreshed once a minute while anything shows them.
 */
import { useEffect, useState } from 'react'
import { COINGECKO, market } from './stellar'
import { API_URL } from './api'

type Prices = Record<string, { usd: number; usd_24h_change?: number }>
/** One answer per set of coins: a screen can show several sets at once. */
const prices = new Map<string, { at: number; p: Promise<Prices> }>()
let ngn: { at: number; p: Promise<{ rate: number; source: 'linq' | 'market' }> } | null = null
const FRESH = 60_000

/** The latest known values, merged across requests; every hook reads these. */
let livePrices: Prices = {}
let knownRate: number | null = null
const subs = new Set<() => void>()
const notify = () => subs.forEach((f) => f())
function useLive() {
  const [, rerender] = useState(0)
  useEffect(() => {
    const f = () => rerender((n) => n + 1)
    subs.add(f)
    return () => void subs.delete(f)
  }, [])
}

export function loadPrices(ids: string[]) {
  const key = [...ids].sort().join(',')
  const known = prices.get(key)
  if (known && Date.now() - known.at <= FRESH) return known.p
  const p = market.prices(ids)
  prices.set(key, { at: Date.now(), p })
  p.then(
    (x) => ((livePrices = { ...livePrices, ...x }), notify()),
    () => void prices.delete(key),
  )
  return p
}
export function loadNgn() {
  if (!ngn || Date.now() - ngn.at > FRESH) {
    const p = !API_URL ? Promise.reject(new Error('no server')) : fetch(`${API_URL.replace(/\/$/, '')}/v1/market/ngn`, { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`rate ${r.status}`))))
    ngn = { at: Date.now(), p }
    p.then(
      (r: { rate: number }) => {
        if (r.rate !== knownRate) (knownRate = r.rate), notify()
      },
      () => (ngn = null),
    )
  }
  return ngn.p
}

/** Runs `fn` now and once a minute while the tab is visible. */
function useEveryMinute(fn: () => void, deps: unknown[]) {
  useEffect(() => {
    fn()
    const t = setInterval(() => !document.hidden && fn(), FRESH)
    const vis = () => !document.hidden && fn()
    document.addEventListener('visibilitychange', vis)
    return () => (clearInterval(t), document.removeEventListener('visibilitychange', vis))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/** Naira per dollar (null until known). */
export function useNgnRate() {
  useLive()
  useEveryMinute(() => void loadNgn().catch(() => {}), [])
  return knownRate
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
  useEveryMinute(() => {
    if (!symbols.length) return
    let tries = 0
    const go = () => loadPrices(symbols.map((s) => COINGECKO[s])).catch(() => ++tries < 3 && setTimeout(go, 4000 * tries))
    go()
  }, [symbols.join()])
  const p = livePrices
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

/** Kept for existing callers; same as `ngn` in lib/format. */
export { ngn as fmtNgn } from './format'

/** The day's market price of USDC in naira and of other coins in dollars, a year back: one request each per page. */
const pastNgn: { p?: Promise<[number, number][]> } = {}
const pastUsd: Record<string, Promise<[number, number][]>> = {}
/** The last daily point at or before `t` (a day's price is stamped at 00:00 UTC). */
const onDay = (points: [number, number][], t: number) => {
  let v: number | null = null
  for (const [pt, pv] of points) if (pt <= t) v = pv
  return v
}

/**
 * What `amount` of `asset` was worth in naira on the day `at`, at that day's market rate (CoinGecko, daily).
 * Null when the asset has no price history, the date is more than a year back, or the rate can't be read.
 */
export async function nairaOn(asset: string, amount: number, at: string): Promise<{ ngn: number; perDollar: number } | null> {
  const t = new Date(at).getTime()
  if (!Number.isFinite(t) || !(amount > 0) || Date.now() - t > 364 * 86_400_000) return null
  pastNgn.p ??= market.ngnHistory(365).then((r) => r.prices, (e) => ((pastNgn.p = undefined), Promise.reject(e)))
  const perDollar = onDay(await pastNgn.p.catch(() => []), t)
  if (!perDollar) return null
  if (asset === 'USDC') return { ngn: amount * perDollar, perDollar }
  const id = COINGECKO[asset]
  if (!id) return null
  pastUsd[id] ??= market.history(id, 365).then((r) => r.prices, (e) => (delete pastUsd[id], Promise.reject(e)))
  const usd = onDay(await pastUsd[id].catch(() => []), t)
  return usd ? { ngn: amount * usd * perDollar, perDollar } : null
}
