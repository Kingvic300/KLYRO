/**
 * Naira rate tools for the Rates page and Home: Klyro's buy and cash-out rates side by side, the weekday
 * the dollar has been cheapest, what a naira amount buys in each coin, your own average cost per dollar,
 * and a small rate card for Home. All read from rates and orders Klyro already has.
 */
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CalendarDays, Scale, ShoppingBag, Wallet } from 'lucide-react'
import { Field, Panel, Skeleton, cx } from './ui'
import { TokenLogo } from './TokenLogo'
import { SignInPrompt, usePrivate } from './StellarGate'
import { cashout, cashoutFeeOf, market, onramp } from '../lib/stellar'
import { naira } from '../lib/rateAlerts'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Klyro's own rates: what $1 costs to buy with naira, and what it pays when cashed out. */
export function BuyCashOutRates() {
  const [r, setR] = useState<{ buy: number | null; buyFee: number; sell: number | null; sellFee: number } | null>(null)
  useEffect(() => {
    Promise.allSettled([onramp.options(), cashout.options()]).then(([b, s]) =>
      setR({
        buy: b.status === 'fulfilled' && b.value.enabled ? b.value.rate : null,
        buyFee: b.status === 'fulfilled' ? b.value.feeBps : 0,
        sell: s.status === 'fulfilled' && s.value.enabled ? s.value.rate : null,
        sellFee: s.status === 'fulfilled' ? s.value.feeBps : 0,
      }),
    )
  }, [])
  const spread = r?.buy && r.sell ? r.buy - r.sell : null
  return (
    <Panel label="Buy and cash-out rates" aside={<Scale className="size-3.5 text-dim" />}>
      {!r ? (
        <Skeleton className="m-5 h-20" />
      ) : (
        <div className="p-5">
          <div className="grid grid-cols-2 gap-3">
            <Link to="/app/buy" className="rounded-2xl bg-raise/60 px-4 py-3 transition-colors hover:bg-raise">
              <p className="text-xs text-dim">Buy $1</p>
              <p className="mt-0.5 font-display text-xl font-semibold tabular-nums">{r.buy ? naira(r.buy) : 'Off now'}</p>
              {r.buy && <p className="text-xs text-dim">Klyro fee {r.buyFee / 100}%</p>}
            </Link>
            <Link to="/app/cash-out" className="rounded-2xl bg-raise/60 px-4 py-3 transition-colors hover:bg-raise">
              <p className="text-xs text-dim">Cash out $1</p>
              <p className="mt-0.5 font-display text-xl font-semibold tabular-nums">{r.sell ? naira(r.sell) : 'Off now'}</p>
              {r.sell && <p className="text-xs text-dim">Klyro fee {r.sellFee / 100}%</p>}
            </Link>
          </div>
          {spread !== null && (
            <p className="mt-3 text-sm text-dim">
              Buying and cashing out straight away would cost {naira(Math.abs(spread))} per $1 in the rate difference, before fees. The rates come from our naira partner and change during the day.
            </p>
          )}
        </div>
      )}
    </Panel>
  )
}

/** Over the last year, how each weekday's market rate compared with its own week. Past days only: not a forecast. */
export function BestDayToBuy() {
  const [days, setDays] = useState<{ day: number; pct: number }[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    market.ngnHistory(365).then(
      (h) => {
        // Each day against the average of the 7 days around it, so the naira's slide over the year doesn't decide the answer.
        const p = h.prices
        const sums = Array.from({ length: 7 }, () => ({ s: 0, n: 0 }))
        for (let i = 3; i < p.length - 3; i++) {
          const wk = p.slice(i - 3, i + 4).reduce((a, x) => a + x[1], 0) / 7
          const d = new Date(p[i][0]).getUTCDay()
          sums[d].s += ((p[i][1] - wk) / wk) * 100
          sums[d].n++
        }
        setDays(sums.map((x, day) => ({ day, pct: x.n ? x.s / x.n : 0 })))
      },
      () => setFailed(true),
    )
  }, [])
  if (failed) return null
  const best = days ? days.reduce((b, x) => (x.pct < b.pct ? x : b)) : null
  const max = days ? Math.max(...days.map((d) => Math.abs(d.pct)), 0.01) : 1
  return (
    <Panel label="Cheapest day for the dollar" aside={<CalendarDays className="size-3.5 text-dim" />}>
      {!days || !best ? (
        <Skeleton className="m-5 h-28" />
      ) : (
        <div className="p-5">
          <p className="text-sm">
            Over the past year, the market rate was lowest on <span className="font-semibold">{DAYS[best.day]}s</span>, {Math.abs(best.pct).toFixed(2)}% under the week around it on average.
          </p>
          <ul className="mt-4 space-y-1.5">
            {[1, 2, 3, 4, 5, 6, 0].map((i) => {
              const d = days[i]
              return (
                <li key={i} className="flex items-center gap-3 text-xs">
                  <span className="w-9 text-dim">{DAYS[i].slice(0, 3)}</span>
                  <span className="relative h-2 flex-1 rounded-full bg-raise">
                    <span className={cx('absolute top-0 h-full rounded-full', d.pct <= 0 ? 'right-1/2 bg-mint' : 'left-1/2 bg-warn')} style={{ width: `${(Math.abs(d.pct) / max) * 50}%` }} />
                  </span>
                  <span className="w-14 text-right tabular-nums">{d.pct >= 0 ? '+' : ''}{d.pct.toFixed(2)}%</span>
                </li>
              )
            })}
          </ul>
          <p className="mt-3 text-xs text-dim">From past market prices (CoinGecko, daily). The differences are small and the past doesn't promise the future.</p>
        </div>
      )}
    </Panel>
  )
}

/** A naira amount in every coin on the page, at today's rates. */
export function WhatNairaBuys({ prices }: { prices: Record<string, number> }) {
  const [v, setV] = useState('50000')
  const n = Number(v.replace(/,/g, '')) || 0
  const coins = Object.entries(prices).filter(([, p]) => p > 0)
  return (
    <Panel label="What your naira buys" aside={<ShoppingBag className="size-3.5 text-dim" />}>
      <div className="p-5">
        <Field label="Naira" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.,]/g, ''))} suffix="NGN" />
        <ul className="mt-4 divide-y divide-line">
          {coins.map(([c, p]) => (
            <li key={c} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="flex items-center gap-2">
                <TokenLogo symbol={c} className="size-6" /> {c === 'USDC' ? 'Dollars' : c}
              </span>
              <span className="font-mono tabular-nums">{(n / p).toLocaleString(undefined, { maximumFractionDigits: p > 100_000 ? 8 : p > 1000 ? 4 : 2 })}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-dim">At today's rates, before fees.</p>
      </div>
    </Panel>
  )
}

/** What your dollars bought with naira cost you on average, against today's cash-out rate. */
export function AverageCost({ today }: { today: number | null }) {
  const orders = usePrivate((a) => onramp.list(a))
  const avg = useMemo(() => {
    const done = (orders.data?.items ?? []).filter((o) => o.status === 'delivered' && Number(o.deliverUsdc) > 0)
    const ngn = done.reduce((a, o) => a + Number(o.amountNgn), 0)
    const usd = done.reduce((a, o) => a + Number(o.deliverUsdc), 0)
    return usd ? { rate: ngn / usd, usd, count: done.length } : null
  }, [orders.data])
  return (
    <Panel label="Your average cost per dollar" aside={<Wallet className="size-3.5 text-dim" />}>
      {orders.needsSignIn ? (
        <SignInPrompt onSignIn={orders.signIn} what="your purchases" />
      ) : !orders.data ? (
        <Skeleton className="m-5 h-16" />
      ) : !avg ? (
        <p className="p-5 text-sm text-dim">
          Buy dollars with naira and this shows what each dollar cost you on average.{' '}
          <Link to="/app/buy" className="font-medium text-fg underline underline-offset-2">
            Buy with naira
          </Link>
        </p>
      ) : (
        <div className="p-5">
          <p className="font-display text-3xl font-semibold tabular-nums">{naira(avg.rate)}</p>
          <p className="mt-1 text-sm text-dim">
            per $1, over {avg.count} purchase{avg.count === 1 ? '' : 's'} ({avg.usd.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC), fees included.
          </p>
          {today && (
            <p className={cx('mt-2 text-sm', today >= avg.rate ? 'text-mint' : 'text-bad')}>
              Today $1 is {naira(today)}: {today >= avg.rate ? 'up' : 'down'} {naira(Math.abs(today - avg.rate))} on what you paid.
            </p>
          )}
        </div>
      )}
    </Panel>
  )
}

/** Home: today's dollar rate and its move over a day, linking to Rates. */
export function RateCard({ className }: { className?: string }) {
  const [r, setR] = useState<{ now: number; pct: number | null } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    market.ngnHistory(2).then(
      (h) => {
        const p = h.prices
        if (!p.length) return setFailed(true)
        const now = p[p.length - 1][1]
        const before = p.find(([t]) => t >= p[p.length - 1][0] - 86_400_000)?.[1]
        setR({ now, pct: before && before !== now ? ((now - before) / before) * 100 : null })
      },
      () => setFailed(true),
    )
  }, [])
  // A placeholder the size of the card while the rate loads, so nothing below it jumps.
  if (!r) return failed ? null : <Skeleton className={cx('h-[60px] rounded-2xl', className)} />
  return (
    <Link to="/app/rates" className={cx('flex items-center justify-between gap-3 rounded-2xl bg-raise/60 px-4 py-3 transition-colors hover:bg-raise', className)}>
      <span className="flex items-center gap-2.5">
        <TokenLogo symbol="USDC" className="size-7" />
        <span>
          <span className="block text-xs text-dim">$1 today</span>
          <span className="block font-display font-semibold tabular-nums">{naira(r.now)}</span>
        </span>
      </span>
      <span className="flex items-center gap-2 text-sm">
        {r.pct !== null && (
          <span className={cx('text-xs font-medium tabular-nums', r.pct >= 0 ? 'text-mint' : 'text-bad')}>
            {r.pct >= 0 ? '+' : ''}
            {r.pct.toFixed(2)}%
          </span>
        )}
        <ArrowRight className="size-4 text-dim" />
      </span>
    </Link>
  )
}

/**
 * What Klyro's fee comes to on a naira purchase or a cash-out, from the fees the server reports. The review
 * before you approve always shows the exact amount, including any cap and the network fee.
 */
export function FeeCalculator() {
  const [o, setO] = useState<{ buyBps: number; sellBps: number; sellMin: number; rate: number | null } | null>(null)
  const [what, setWhat] = useState<'buy' | 'sell'>('buy')
  const [v, setV] = useState('100')
  useEffect(() => {
    Promise.allSettled([onramp.options(), cashout.options()]).then(([b, s]) =>
      setO({ buyBps: b.status === 'fulfilled' ? b.value.feeBps : 0, sellBps: s.status === 'fulfilled' ? s.value.feeBps : 0, sellMin: (s.status === 'fulfilled' && s.value.feeMinUsdc) || 0, rate: s.status === 'fulfilled' ? s.value.rate : null }),
    )
  }, [])
  const n = Number(v.replace(/,/g, '')) || 0
  const bps = o ? (what === 'buy' ? o.buyBps : o.sellBps) : 0
  const least = what === 'sell' && o ? o.sellMin : 0
  const fee = n > 0 ? cashoutFeeOf(n, { feeBps: bps, feeMinUsdc: least }) : 0
  return (
    <Panel label="Fee calculator">
      <div className="space-y-3 p-5 text-sm">
        <div className="flex gap-2">
          {(['buy', 'sell'] as const).map((k) => (
            <button key={k} onClick={() => setWhat(k)} aria-pressed={what === k} className={cx('rounded-full border px-3 py-1 text-xs font-medium', what === k ? 'border-fg bg-raise' : 'border-line text-dim')}>
              {k === 'buy' ? 'Buy with naira' : 'Cash out'}
            </button>
          ))}
        </div>
        <Field label="Dollars" inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.,]/g, ''))} suffix="USD" />
        {!o ? (
          <Skeleton className="h-10" />
        ) : (
          <p>
            Klyro's fee: <span className="font-semibold tabular-nums">${fee.toFixed(2)}</span> ({bps / 100}%{least ? `, at least $${least}` : ''})
            {o.rate ? <span className="text-dim">, about {naira(fee * o.rate)}</span> : null}.{' '}
            {what === 'buy' ? `You receive about $${Math.max(0, n - fee).toFixed(2)} USDC.` : `The bank gets about ${o.rate ? naira(Math.max(0, n - fee) * o.rate) : '…'}.`}
          </p>
        )}
        <p className="text-xs text-dim">Network fees are a cent or two. The review before you approve shows the exact fee, including any cap.</p>
      </div>
    </Panel>
  )
}
