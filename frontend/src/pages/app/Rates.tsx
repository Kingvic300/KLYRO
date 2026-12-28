import { useEffect, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowDown, ArrowDownUp, ArrowUp, BellPlus, BellRing, Trash2 } from 'lucide-react'
import { Button, Empty, Field, PageHead, Panel, Segmented, Skeleton, ago, cx, rise } from '../../components/ui'
import { LineChart } from '../../components/Charts'
import { PullToRefresh, haptic } from '../../components/Pro'
import { toast } from '../../components/Toast'
import { TokenLogo } from '../../components/TokenLogo'
import { loadNgn } from '../../lib/worth'
import { COINGECKO, market } from '../../lib/stellar'
import { AverageCost, BestDayToBuy, BuyCashOutRates, FeeCalculator, WhatNairaBuys } from '../../components/RateTools'
import { addRateAlert, naira, nairaPrices, removeRateAlert, unit, useRateAlerts } from '../../lib/rateAlerts'

const RANGES = [
  { value: 7, label: '7D' },
  { value: 30, label: '1M' },
  { value: 90, label: '3M' },
  { value: 365, label: '1Y' },
]

const COINS = ['USDC', 'XLM', 'SUI', 'STRK', 'ETH', 'MON', 'BTC', 'SOL', 'INJ', 'GNOT', 'USDT']

/** Naira history: the coin's dollar price each day, at that day's naira rate. */
async function history(coin: string, days: number): Promise<[number, number][]> {
  if (coin === 'USDC') return (await market.ngnHistory(days)).prices
  const [usd, fx] = await Promise.all([market.history(COINGECKO[coin]!, days), market.ngnHistory(days)])
  return usd.prices.flatMap(([t, p]) => {
    const rate = fx.prices.reduce<[number, number] | null>((best, x) => (!best || Math.abs(x[0] - t) < Math.abs(best[0] - t) ? x : best), null)?.[1]
    return rate ? [[t, p * rate] as [number, number]] : []
  })
}

/** Every coin in naira: the price now, how it moved, a quick converter, and alerts. */
export default function Rates() {
  const [coin, setCoin] = useState('USDC')
  const [prices, setPrices] = useState<Record<string, number>>({})
  const [source, setSource] = useState<'linq' | 'market' | null>(null)
  const [days, setDays] = useState(30)
  const [hist, setHist] = useState<{ key: string; prices: [number, number][] | null } | null>(null)
  const key = `${coin}:${days}`
  const load = async () => {
    const [p, r, h] = await Promise.allSettled([nairaPrices(COINS), loadNgn(), history(coin, days)])
    if (p.status === 'fulfilled') setPrices(p.value)
    if (r.status === 'fulfilled') setSource(r.value.source)
    setHist({ key, prices: h.status === 'fulfilled' ? h.value : null })
  }
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin, days])

  const shown = hist?.key === key ? hist : null
  const points = useMemo(() => (shown?.prices ?? []).map(([t, v]) => ({ t, v })), [shown])
  const rate = prices[coin] ?? null
  // Market to market: today's cash-out rate is not the rate the chart's first day was measured in.
  const change = points.length > 1 ? ((points.at(-1)!.v - points[0]!.v) / points[0]!.v) * 100 : null
  const lo = points.length ? Math.min(...points.map((p) => p.v)) : null
  const hi = points.length ? Math.max(...points.map((p) => p.v)) : null

  return (
    <PullToRefresh onRefresh={load}>
      <PageHead title="Rates">What each coin is worth in naira. The dollar figure is the rate Klyro uses for your balance and cash-outs; the charts show market prices. Market data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="font-medium text-acid-ink underline underline-offset-2">CoinGecko</a>.</PageHead>
      <div role="radiogroup" aria-label="Coin" className="mb-4 flex gap-2 overflow-x-auto pb-1">
        {COINS.map((c) => (
          <button key={c} role="radio" aria-checked={coin === c} onClick={() => (haptic(), setCoin(c))} className={cx('flex shrink-0 items-center gap-2 rounded-full border py-1.5 pr-3.5 pl-1.5 text-left transition-colors', coin === c ? 'border-fg bg-raise' : 'border-line hover:border-line-strong')}>
            <TokenLogo symbol={c} className="size-7" />
            <span>
              <span className="block text-xs font-medium">{c}</span>
              <span className="block text-xs text-dim tabular-nums">{prices[c] ? naira(prices[c]) : '—'}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        <div className="space-y-6">
          <motion.section variants={rise} className="theme-dark relative overflow-hidden rounded-hero bg-panel p-6 text-fg sm:p-8">
            <div className="relative flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-sm text-dim">{unit(coin)} today</p>
                {rate ? <p className="mt-1 font-display text-5xl font-semibold tracking-tight tabular-nums sm:text-6xl">{naira(rate)}</p> : <Skeleton className="mt-2 h-14 w-56" />}
                <p className="mt-2 flex items-center gap-2 text-sm text-dim">
                  {change !== null && (
                    <span className={cx('inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium', change >= 0 ? 'bg-mint/15 text-mint' : 'bg-bad/15 text-bad')}>
                      {change >= 0 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
                      {Math.abs(change).toFixed(2)}%
                    </span>
                  )}
                  {change !== null && <span>over {RANGES.find((r) => r.value === days)?.label}</span>}
                  {coin === 'USDC' && source && <span>, {source === 'linq' ? 'Cash-out rate' : 'Market rate'}</span>}
                </p>
              </div>
              <Segmented value={days} options={RANGES} onChange={setDays} />
            </div>
            <div className="relative mt-6">
              {!shown ? (
                <Skeleton className="h-[220px] w-full" />
              ) : shown.prices ? (
                <LineChart points={points} height={220} format={naira} label={`Naira per ${coin}`} />
              ) : (
                <p className="py-16 text-center text-sm text-dim">The chart is not available right now. Pull down or come back in a minute.</p>
              )}
            </div>
            {lo !== null && hi !== null && (
              <div className="relative mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm sm:grid-cols-3">
                <Stat label="Lowest" value={naira(lo)} />
                <Stat label="Highest" value={naira(hi)} />
                <Stat label="Average" value={naira(points.reduce((s, p) => s + p.v, 0) / points.length)} className="hidden sm:block" />
              </div>
            )}
          </motion.section>
          <Converter coin={coin} rate={rate} />
          <WhatNairaBuys prices={prices} />
          <BestDayToBuy />
        </div>
        <div className="space-y-6">
          <Alerts key={coin} coin={coin} rate={rate} />
          <BuyCashOutRates />
          <FeeCalculator />
          <AverageCost today={prices.USDC ?? null} />
        </div>
      </div>
    </PullToRefresh>
  )
}

function Stat({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <p className="text-xs text-dim">{label}</p>
      <p className="mt-0.5 font-medium tabular-nums">{value}</p>
    </div>
  )
}

function Converter({ coin, rate }: { coin: string; rate: number | null }) {
  const [usdFirst, setUsdFirst] = useState(true)
  const [v, setV] = useState('100')
  const name = coin === 'USDC' ? 'Dollars' : coin
  const n = Number(v.replace(/,/g, '')) || 0
  const out = rate ? (usdFirst ? naira(n * rate) : `${(n / rate).toLocaleString(undefined, { maximumFractionDigits: coin === 'USDC' ? 2 : 8 })} ${coin === 'USDC' ? 'USD' : coin}`) : '—'
  return (
    <Panel label="Convert">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-end">
        <Field label={usdFirst ? name : 'Naira'} inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.,]/g, ''))} suffix={usdFirst ? (coin === 'USDC' ? 'USD' : coin) : 'NGN'} className="flex-1" />
        <button onClick={() => (haptic(), setUsdFirst(!usdFirst))} aria-label="Swap currencies" className="grid size-11 shrink-0 place-items-center self-center rounded-full border border-line transition-transform hover:bg-raise active:rotate-180 sm:self-end">
          <ArrowDownUp className="size-4" />
        </button>
        <div className="flex-1">
          <span className="micro mb-1.5 block">{usdFirst ? 'Naira' : name}</span>
          <p className="flex h-11 items-center rounded-xl bg-raise px-3.5 font-display text-lg font-semibold tabular-nums">{out}</p>
        </div>
      </div>
    </Panel>
  )
}

function Alerts({ coin, rate }: { coin: string; rate: number | null }) {
  const alerts = useRateAlerts()
  const [target, setTarget] = useState('')
  const t = Number(target.replace(/,/g, ''))
  const valid = rate !== null && t > 0 && Math.abs(t - rate) >= rate * 0.001
  const canNotify = typeof Notification !== 'undefined' && Notification.permission === 'default'
  return (
    <Panel label="Rate alerts" aside={<BellRing className="size-3.5 text-dim" />}>
      <form
        className="space-y-3 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid || rate === null) return
          addRateAlert(t, rate, coin)
          haptic('success')
          toast.success('Alert set', `We'll tell you when ${unit(coin)} ${t >= rate ? 'reaches' : 'falls to'} ${naira(t)}.`)
          setTarget('')
          if (canNotify) Notification.requestPermission().catch(() => {})
        }}
      >
        <Field
          label={`Tell me when ${unit(coin)} reaches`}
          inputMode="decimal"
          placeholder={rate ? String(Number((rate * 1.02).toPrecision(3))) : ''}
          value={target}
          onChange={(e) => setTarget(e.target.value.replace(/[^\d.,]/g, ''))}
          suffix="NGN"
          hint={rate && t > 0 ? (t >= rate ? `Alerts when the rate goes up by ${naira(t - rate)}` : `Alerts when the rate comes down by ${naira(rate - t)}`) : 'Checked every few minutes while Klyro is open.'}
        />
        {rate && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Set the target by a percentage">
            {[-5, -2, 2, 5].map((pc) => (
              <button key={pc} type="button" onClick={() => (haptic(), setTarget(String(Number((rate * (1 + pc / 100)).toPrecision(coin === 'USDC' ? 6 : 4)))))} className="rounded-full border border-line px-3 py-1 text-xs font-medium tabular-nums hover:bg-raise">
                {pc > 0 ? '+' : ''}
                {pc}%
              </button>
            ))}
          </div>
        )}
        <Button type="submit" variant="primary" className="w-full" disabled={!valid}>
          <BellPlus className="size-4" /> Set alert
        </Button>
      </form>
      {alerts.length === 0 ? (
        <Empty icon={<BellRing className="size-5" />} title="No alerts yet">
          Set a rate above and we'll let you know the moment it gets there.
        </Empty>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {alerts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-5 py-3">
              <span className={cx('grid size-9 shrink-0 place-items-center rounded-full', a.firedAt ? 'bg-mint/15 text-mint' : 'bg-raise text-dim')}>{a.dir === 'up' ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {a.symbol === 'USDC' || !a.symbol ? 'Dollar' : a.symbol} {a.dir === 'up' ? 'rises to' : 'falls to'} {naira(a.target)}
                </span>
                <span className="block text-xs text-dim">{a.firedAt ? `Reached ${ago(a.firedAt)} at ${naira(a.firedRate ?? a.target)}` : `Waiting, set ${ago(a.createdAt)}`}</span>
              </span>
              <button onClick={() => removeRateAlert(a.id)} aria-label="Remove alert" className="grid size-9 place-items-center rounded-full text-dim hover:bg-raise hover:text-bad">
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
