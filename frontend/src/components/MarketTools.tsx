/**
 * Market extras, all from CoinGecko data Klyro already reads and notes kept on this device: a regular-buying
 * calculator, a price target you watch, your own notes on a coin, a side-by-side with another coin, the
 * market's mood from how many of the top coins are up, and top movers for Home.
 */
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Calculator, Gauge, NotebookPen, Scale, Target, TrendingUp } from 'lucide-react'
import { Field, Panel, Segmented, Skeleton, cx } from './ui'
import { market, marketData, type MdRow } from '../lib/stellar'

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 6 : 2 })}`
const local = <T,>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback
  } catch {
    return fallback
  }
}

/** "If you had bought $X every week for N months": coins bought at each week's price, worth today's price. Past prices only. */
export function DcaCalculator({ id, symbol }: { id: string; symbol: string }) {
  const [each, setEach] = useState('10')
  const [months, setMonths] = useState<3 | 6 | 12>(6)
  const [prices, setPrices] = useState<[number, number][] | null>(null)
  useEffect(() => {
    setPrices(null)
    market.history(id, 365).then((h) => setPrices(h.prices), () => setPrices([]))
  }, [id])
  const r = useMemo(() => {
    if (!prices?.length) return null
    const amt = Number(each) || 0
    const since = Date.now() - months * 30 * 86_400_000
    const weekly = prices.filter(([t]) => t >= since).filter((_, i) => i % 7 === 0)
    const coins = weekly.reduce((a, [, p]) => a + (p > 0 ? amt / p : 0), 0)
    const paid = weekly.length * amt
    const now = prices[prices.length - 1][1]
    return { paid, worth: coins * now, coins, buys: weekly.length }
  }, [prices, each, months])
  return (
    <Panel label="Regular buying" aside={<Calculator className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5 text-sm">
        <Field label={`Dollars each week into ${symbol}`} inputMode="decimal" value={each} onChange={(e) => setEach(e.target.value.replace(/[^\d.]/g, ''))} />
        <Segmented
          value={months}
          onChange={setMonths}
          options={[
            { value: 3, label: '3 months' },
            { value: 6, label: '6 months' },
            { value: 12, label: '1 year' },
          ]}
        />
        {!prices ? (
          <Skeleton className="h-12" />
        ) : !r ? (
          <p className="text-dim">No price history for this coin.</p>
        ) : (
          <p>
            {r.buys} buys, {usd(r.paid)} in all, would be worth <span className={cx('font-semibold', r.worth >= r.paid ? 'text-mint' : 'text-bad')}>{usd(r.worth)}</span> today ({r.paid ? `${r.worth >= r.paid ? '+' : ''}${(((r.worth - r.paid) / r.paid) * 100).toFixed(1)}%` : '—'}).
          </p>
        )}
        <p className="text-xs text-dim">From past daily prices, before fees. The past doesn't promise the future.</p>
      </div>
    </Panel>
  )
}

/** A price you are watching for, and how far it is. Shown here only; no alert is sent. */
export function PriceTarget({ id, price }: { id: string; price: number | null }) {
  const key = `klyro.target.${id}`
  const [t, setT] = useState(() => local<string>(key, ''))
  const n = Number(t)
  return (
    <Panel label="Your price target" aside={<Target className="size-3.5 text-dim" />}>
      <div className="space-y-2 p-5 text-sm">
        <Field label="Target price ($)" inputMode="decimal" value={t} onChange={(e) => (setT(e.target.value.replace(/[^\d.]/g, '')), localStorage.setItem(key, JSON.stringify(e.target.value.replace(/[^\d.]/g, ''))))} />
        {n > 0 && price ? <p>{n >= price ? `${(((n - price) / price) * 100).toFixed(1)}% above today's price` : `${(((price - n) / price) * 100).toFixed(1)}% below today's price`}</p> : <p className="text-dim">Kept on this device.</p>}
      </div>
    </Panel>
  )
}

/** Your notes on a coin, kept on this device. */
export function CoinNotes({ id }: { id: string }) {
  const key = `klyro.coinNote.${id}`
  const [v, setV] = useState(() => local<string>(key, ''))
  return (
    <Panel label="Your notes" aside={<NotebookPen className="size-3.5 text-dim" />}>
      <div className="p-5">
        <textarea
          aria-label="Your notes on this coin"
          value={v}
          maxLength={1000}
          onChange={(e) => (setV(e.target.value), localStorage.setItem(key, JSON.stringify(e.target.value)))}
          placeholder="Why you hold it, when you'd sell…"
          className="min-h-24 w-full rounded-xl border border-line bg-ink p-3 text-sm"
        />
        <p className="mt-1 text-xs text-dim">Kept on this device only.</p>
      </div>
    </Panel>
  )
}

const PEERS: Record<string, string> = { bitcoin: 'Bitcoin', ethereum: 'Ethereum', stellar: 'Stellar', solana: 'Solana', sui: 'Sui' }
/** This coin against another over 30 days, 90 days and a year. */
export function CompareCoins({ id, name }: { id: string; name: string }) {
  const [other, setOther] = useState(id === 'bitcoin' ? 'ethereum' : 'bitcoin')
  const [h, setH] = useState<Record<string, [number, number][]>>({})
  useEffect(() => {
    for (const c of [id, other]) if (!h[c]) market.history(c, 365).then((r) => setH((x) => ({ ...x, [c]: r.prices })), () => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, other])
  const change = (c: string, days: number) => {
    const p = h[c]
    if (!p?.length) return null
    const since = Date.now() - days * 86_400_000
    const first = p.find(([t]) => t >= since)?.[1]
    const last = p[p.length - 1][1]
    return first ? ((last - first) / first) * 100 : null
  }
  const pct = (v: number | null) => (v === null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`)
  return (
    <Panel label="Compare" aside={<Scale className="size-3.5 text-dim" />}>
      <div className="p-5 text-sm">
        <label className="block">
          <span className="micro mb-1.5 block">Against</span>
          <select value={other} onChange={(e) => setOther(e.target.value)} className="h-10 w-full rounded-xl border border-line bg-ink px-3">
            {Object.entries(PEERS)
              .filter(([k]) => k !== id)
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
        </label>
        <table className="mt-3 w-full">
          <thead>
            <tr className="text-left text-xs text-dim">
              <th className="py-1 font-normal"></th>
              <th className="py-1 text-right font-normal">30 days</th>
              <th className="py-1 text-right font-normal">90 days</th>
              <th className="py-1 text-right font-normal">1 year</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {[
              [id, name],
              [other, PEERS[other]],
            ].map(([c, n]) => (
              <tr key={c}>
                <td className="py-1">{n}</td>
                {[30, 90, 365].map((d) => {
                  const v = change(c, d)
                  return (
                    <td key={d} className={cx('py-1 text-right', v !== null && (v >= 0 ? 'text-mint' : 'text-bad'))}>
                      {pct(v)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

/** How many of the top coins are up today, and by how much on average. A summary of prices, not advice. */
export function MarketMood({ rows }: { rows: MdRow[] }) {
  const ch = rows.map((r) => r.change24h).filter((v): v is number => typeof v === 'number')
  if (ch.length < 10) return null
  const up = ch.filter((v) => v > 0).length / ch.length
  const avg = ch.reduce((a, b) => a + b, 0) / ch.length
  const mood = up >= 0.75 ? 'Very upbeat' : up >= 0.55 ? 'Upbeat' : up > 0.45 ? 'Mixed' : up > 0.25 ? 'Gloomy' : 'Very gloomy'
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-line px-4 py-3 text-sm">
      <Gauge className="size-4 text-dim" />
      <span className="font-medium">Market mood: {mood}</span>
      <span className="text-dim">
        {Math.round(up * 100)}% of the top {ch.length} coins are up today, {avg >= 0 ? '+' : ''}
        {avg.toFixed(2)}% on average.
      </span>
      <span className="relative ml-auto h-2 w-32 overflow-hidden rounded-full bg-bad/30">
        <span className="absolute inset-y-0 left-0 rounded-full bg-mint" style={{ width: `${up * 100}%` }} />
      </span>
    </div>
  )
}

/** Home: the three biggest risers among the top coins today. */
export function TopMovers({ className }: { className?: string }) {
  const [rows, setRows] = useState<MdRow[] | null>(null)
  useEffect(() => {
    marketData.movers('gainers').then((r) => setRows(r.data.slice(0, 3)), () => setRows([]))
  }, [])
  if (rows === null)
    return (
      <div className={className} role="status" aria-label="Loading top movers">
        <Skeleton className="h-4 w-32" />
        <div className="mt-2 grid grid-cols-3 gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 rounded-2xl" />
          ))}
        </div>
      </div>
    )
  if (!rows.length) return null
  return (
    <div className={className}>
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm text-dim">
          <TrendingUp className="size-3.5" /> Top movers today
        </p>
        <Link to="/app/market" className="text-xs font-medium text-dim hover:text-fg">
          Market
        </Link>
      </div>
      <ul className="mt-2 grid grid-cols-3 gap-2">
        {rows.map((r) => (
          <li key={r.coinId}>
            <Link to={`/app/market?coin=${r.coinId}`} className="block rounded-2xl bg-raise/60 px-3 py-2.5 hover:bg-raise">
              <span className="flex items-center gap-1.5 text-sm font-medium">
                {r.image && <img src={r.image} alt="" className="size-4 rounded-full" />}
                {r.symbol}
              </span>
              <span className="text-xs text-mint tabular-nums">+{(r.change24h ?? 0).toFixed(1)}%</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
