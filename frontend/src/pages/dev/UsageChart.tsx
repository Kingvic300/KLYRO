/** Thirty days of use, for one app or all of them: the total, then a bar for each day. */
import type { ReactNode } from 'react'
import { Bars } from '../../components/Charts'
import type { devApps } from '../../lib/stellar'
import { plural, usd } from './parts'

export type Metric = 'transactions' | 'volume' | 'calls'
type AppUsage = Awaited<ReturnType<typeof devApps.usage>>

/** What the server bills as a transaction (TX_METRICS in service/connect/connect.ts). It also counts reads and lookups, which are not. */
const BILLED = new Set(['payment', 'naira_order', 'naira_payout', 'klyro_payout'])
const DAY = 86_400_000
const nice = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })
const FORMAT: Record<Metric, (n: number) => string> = { transactions: (n) => plural(n, 'transaction'), calls: (n) => plural(n, 'call'), volume: usd }
const NONE: Record<Metric, string> = {
  transactions: 'No transactions yet. Payments, naira orders and payouts show here.',
  volume: 'No payments yet. What people pay your requests shows here.',
  calls: 'No calls yet. Each request to the API shows here.',
}

export function UsageChart({ usage, metric, what, children }: { usage: AppUsage[]; metric: Metric; what: string; children?: ReactNode }) {
  const byDay = new Map<string, number>()
  for (const u of usage)
    for (const d of u.days) {
      const v = metric === 'volume' ? (d.metric === 'payment' ? d.amount : 0) : (metric === 'calls' ? d.metric === 'call' : BILLED.has(d.metric)) ? d.count : 0
      byDay.set(d.day, (byDay.get(d.day) ?? 0) + v)
    }
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.now() - (29 - i) * DAY).toISOString().slice(0, 10))
  const bars = days.map((d) => ({ label: nice(d), v: byDay.get(d) ?? 0 }))
  const total = bars.reduce((s, b) => s + b.v, 0)
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="font-display text-5xl font-semibold tracking-tight tabular-nums">{metric === 'volume' ? usd(total) : total.toLocaleString()}</p>
          <p className="mt-1 text-dim">Last 30 days, {what}</p>
        </div>
        {children}
      </div>
      <div className="mt-8 [--series-1:var(--k-accent)]">
        {total ? <Bars label={`${what}: ${metric} each day`} height={200} format={FORMAT[metric]} bars={bars} /> : <p className="grid h-[222px] place-items-center rounded-card border border-dashed border-line-strong px-6 text-center text-dim">{NONE[metric]}</p>}
      </div>
    </>
  )
}
