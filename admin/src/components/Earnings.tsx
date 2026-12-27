/** What Klyro has made in fees: totals, a bar for each day, where it came from, and every fee in a list. On the Treasury page. */
import { useState } from 'react'
import { api } from '../lib/api'
import { ago, explorer, num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Bars } from './Chart'
import { Coin } from './TokenLogo'
import { Card, ErrorBox, Sk, cx, useLoad } from './ui'

const SOURCE: Record<string, string> = { cashout: 'Cash-outs', onramp: 'Naira purchases', bill: 'Bills', cctp: 'USDC sent by Circle', bridge: 'Sends to other networks', bridge_in: 'Coins received from other networks', move: 'Moves between networks', payout: 'Payouts', swap: 'Swaps', payment: 'Payments to apps and merchants', klyro_id: 'Klyro IDs', inj_swap: 'INJ swapped to USDC' }
const PERIODS = [7, 30, 90, 365]

export function Earnings() {
  const { network } = useAdmin()
  const [days, setDays] = useState(30)
  const e = useLoad(() => api.earnings(days), [days])
  return (
    <section aria-label="What Klyro made">
      <div className="mt-10 mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold tracking-[-0.02em]">What Klyro made</h2>
        <div className="flex gap-1 rounded-full bg-raise p-1" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p} type="button" aria-pressed={days === p} onClick={() => setDays(p)} className={cx('rounded-full px-3 py-1 text-xs font-medium', days === p ? 'bg-panel text-fg' : 'text-dim hover:text-fg')}>
              {p === 365 ? '1 year' : `${p} days`}
            </button>
          ))}
        </div>
      </div>
      {e.error ? (
        <ErrorBox error={e.error} onRetry={e.reload} />
      ) : !e.data ? (
        <Sk className="h-48 w-full rounded-2xl" />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <ul className="divide-y divide-line">
                {!e.data.totals.length && <li className="px-5 py-8 text-center text-sm text-dim">No fees yet.</li>}
                {e.data.totals.map((t) => (
                  <li key={t.asset} className="flex items-center justify-between gap-4 px-5 py-4">
                    <span className="flex items-center gap-2.5 text-sm text-dim">
                      <Coin symbol={t.asset} />
                    </span>
                    <span className="text-right">
                      <span className="block font-display text-2xl leading-tight font-semibold num">{num(t.period, 4)}</span>
                      <span className="block text-xs text-dim num">{num(t.all, 4)} since the start</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
            <Bars title="USDC a day" series={e.data.series.map((s) => ({ day: s.day, n: Number(s.usdc) })) as never} format={(n) => num(n, 4)} />
          </div>
          {e.data.sources.length > 0 && (
            <Card title="Where it came from">
              <ul className="divide-y divide-line">
                {e.data.sources.map((s) => (
                  <li key={s.source + s.asset} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                    <span className="min-w-0">
                      <span className="font-medium">{SOURCE[s.source] ?? s.source}</span> <span className="text-dim">{s.n} {s.n === 1 ? 'fee' : 'fees'}</span>
                    </span>
                    <span className="shrink-0 font-semibold num">
                      {num(s.total, 7)} {s.asset}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {e.data.history.length > 0 && (
            <Card title="History">
              <ul className="max-h-[28rem] divide-y divide-line overflow-y-auto">
                {e.data.history.map((h, i) => {
                  const back = Number(h.amount) < 0
                  const sum = `${back ? '−' : '+'}${num(Math.abs(Number(h.amount)), 7)} ${h.asset}`
                  return (
                    <li key={i} className="flex items-center justify-between gap-4 px-5 py-2.5 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate">{SOURCE[h.source] ?? h.source}{back && ', given back'}</span>
                        <span className="block text-xs text-dim">{ago(h.at)}</span>
                      </span>
                      {h.tx && /^[0-9a-f]{64}$/.test(h.tx) ? (
                        <a href={explorer(network, 'tx', h.tx)} target="_blank" rel="noreferrer" className={cx('shrink-0 font-semibold num hover:underline', back ? 'text-bad' : 'text-mint')}>{sum}</a>
                      ) : (
                        <span className={cx('shrink-0 font-semibold num', back ? 'text-bad' : 'text-mint')}>{sum}</span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}
          <p className="text-xs text-dim">Fees Klyro kept, less any given back. Network fees people pay are left out, and so is what Klyro spends on gas.</p>
        </div>
      )}
    </section>
  )
}
