import { useEffect, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowDown, ArrowDownUp, ArrowUp, BellPlus, BellRing, Trash2 } from 'lucide-react'
import { Button, Empty, Field, PageHead, Panel, Segmented, Skeleton, ago, cx, rise } from '../../components/ui'
import { LineChart } from '../../components/Charts'
import { PullToRefresh, haptic } from '../../components/Pro'
import { toast } from '../../components/Toast'
import { loadNgn } from '../../lib/worth'
import { market } from '../../lib/stellar'
import { ngn, ngnWhole } from '../../lib/format'
import { addRateAlert, removeRateAlert, useRateAlerts } from '../../lib/rateAlerts'

const RANGES = [
  { value: 7, label: '7D' },
  { value: 30, label: '1M' },
  { value: 90, label: '3M' },
  { value: 365, label: '1Y' },
]

/** The dollar in naira: today's rate, how it moved, a quick converter, and alerts. */
export default function Rates() {
  const [rate, setRate] = useState<{ rate: number; source: 'paycrest' | 'market' } | null>(null)
  const [days, setDays] = useState(30)
  const [hist, setHist] = useState<[number, number][] | null>(null)
  const [histErr, setHistErr] = useState(false)
  const load = async () => {
    const [r, h] = await Promise.allSettled([loadNgn(), market.ngnHistory(days)])
    if (r.status === 'fulfilled') setRate(r.value)
    if (h.status === 'fulfilled') {
      setHist(h.value.prices)
      setHistErr(false)
    } else setHistErr(true)
  }
  useEffect(() => {
    setHist(null)
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days])

  const points = useMemo(() => (hist ?? []).map(([t, v]) => ({ t, v })), [hist])
  const first = points[0]?.v
  const change = rate && first ? ((rate.rate - first) / first) * 100 : null
  const lo = points.length ? Math.min(...points.map((p) => p.v)) : null
  const hi = points.length ? Math.max(...points.map((p) => p.v)) : null

  return (
    <PullToRefresh onRefresh={load}>
      <PageHead title="Dollar rate">
        What one US dollar (USDC) is worth in naira. Today's figure is the rate Klyro uses for your balance and cash-outs; the chart shows the market rate.
      </PageHead>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
        <div className="space-y-6">
          <motion.section variants={rise} className="theme-dark relative overflow-hidden rounded-[28px] bg-panel p-6 text-fg sm:p-8">
            <div className="grid-field pointer-events-none absolute inset-0 opacity-50 [mask-image:radial-gradient(ellipse_at_90%_0%,black,transparent_70%)]" />
            <div className="relative flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-sm text-dim">$1 today</p>
                {rate ? <p className="mt-1 font-display text-5xl font-semibold tracking-tight tabular-nums sm:text-6xl">{ngn(rate.rate)}</p> : <Skeleton className="mt-2 h-14 w-56" />}
                <p className="mt-2 flex items-center gap-2 text-sm text-dim">
                  {change !== null && (
                    <span className={cx('inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium', change >= 0 ? 'bg-bad/15 text-bad' : 'bg-mint/15 text-mint')}>
                      {change >= 0 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
                      {Math.abs(change).toFixed(2)}%
                    </span>
                  )}
                  {change !== null && <span>over {RANGES.find((r) => r.value === days)?.label}</span>}
                  {rate && <span>· {rate.source === 'paycrest' ? 'Cash-out rate' : 'Market rate'}</span>}
                </p>
              </div>
              <Segmented value={days} options={RANGES} onChange={setDays} />
            </div>
            <div className="relative mt-6">
              {hist ? (
                <LineChart points={points} height={220} format={ngnWhole} label="Naira per dollar" />
              ) : histErr ? (
                <p className="py-16 text-center text-sm text-dim">The chart is not available right now. Pull down or come back in a minute.</p>
              ) : (
                <Skeleton className="h-[220px] w-full" />
              )}
            </div>
            {lo !== null && hi !== null && (
              <div className="relative mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm sm:grid-cols-3">
                <Stat label="Lowest" value={ngnWhole(lo)} />
                <Stat label="Highest" value={ngnWhole(hi)} />
                <Stat label="Average" value={ngnWhole(points.reduce((s, p) => s + p.v, 0) / points.length)} className="hidden sm:block" />
              </div>
            )}
          </motion.section>
          <Converter rate={rate?.rate ?? null} />
        </div>
        <Alerts rate={rate?.rate ?? null} />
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

function Converter({ rate }: { rate: number | null }) {
  const [usdFirst, setUsdFirst] = useState(true)
  const [v, setV] = useState('100')
  const n = Number(v.replace(/,/g, '')) || 0
  const out = rate ? (usdFirst ? ngn(n * rate) : `$${(n / rate).toLocaleString(undefined, { maximumFractionDigits: 2 })}`) : '—'
  return (
    <Panel label="Convert">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-end">
        <Field label={usdFirst ? 'Dollars' : 'Naira'} inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.,]/g, ''))} suffix={usdFirst ? 'USD' : 'NGN'} className="flex-1" />
        <button onClick={() => (haptic(), setUsdFirst(!usdFirst))} aria-label="Swap currencies" className="grid size-11 shrink-0 place-items-center self-center rounded-full border border-line transition-transform hover:bg-raise active:rotate-180 sm:self-end">
          <ArrowDownUp className="size-4" />
        </button>
        <div className="flex-1">
          <span className="micro mb-1.5 block">{usdFirst ? 'Naira' : 'Dollars'}</span>
          <p className="flex h-11 items-center rounded-xl bg-raise px-3.5 font-display text-lg font-semibold tabular-nums">{out}</p>
        </div>
      </div>
    </Panel>
  )
}

function Alerts({ rate }: { rate: number | null }) {
  const alerts = useRateAlerts()
  const [target, setTarget] = useState('')
  const t = Number(target.replace(/,/g, ''))
  const valid = rate !== null && t > 100 && t < 100_000 && Math.abs(t - rate) >= 1
  const canNotify = typeof Notification !== 'undefined' && Notification.permission === 'default'
  return (
    <Panel label="Rate alerts" aside={<BellRing className="size-3.5 text-dim" />}>
      <form
        className="space-y-3 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid || rate === null) return
          addRateAlert(t, rate)
          haptic('success')
          toast.success('Alert set', `We'll tell you when $1 ${t >= rate ? 'reaches' : 'falls to'} ${ngnWhole(t)}.`)
          setTarget('')
          if (canNotify) Notification.requestPermission().catch(() => {})
        }}
      >
        <Field
          label="Tell me when $1 reaches"
          inputMode="decimal"
          placeholder={rate ? String(Math.round(rate / 10) * 10 + 20) : '1600'}
          value={target}
          onChange={(e) => setTarget(e.target.value.replace(/[^\d.,]/g, ''))}
          suffix="NGN"
          hint={rate && t > 100 ? (t >= rate ? `Alerts when the rate goes up by ${ngnWhole(t - rate)}` : `Alerts when the rate comes down by ${ngnWhole(rate - t)}`) : 'Checked every few minutes while Klyro is open.'}
        />
        <Button type="submit" variant="primary" className="w-full" disabled={!valid}>
          <BellPlus className="size-4" /> Set alert
        </Button>
      </form>
      {alerts.length === 0 ? (
        <Empty icon={<BellRing className="size-5" />} title="No alerts yet">
          Set a rate above and we'll let you know the moment the dollar gets there.
        </Empty>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {alerts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-5 py-3">
              <span className={cx('grid size-9 shrink-0 place-items-center rounded-full', a.firedAt ? 'bg-mint/15 text-mint' : 'bg-raise text-dim')}>{a.dir === 'up' ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {a.dir === 'up' ? 'Rises to' : 'Falls to'} {ngnWhole(a.target)}
                </span>
                <span className="block text-xs text-dim">{a.firedAt ? `Reached ${ago(a.firedAt)} at ${ngnWhole(a.firedRate ?? a.target)}` : `Waiting · set ${ago(a.createdAt)}`}</span>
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
