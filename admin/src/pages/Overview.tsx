import { useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, ChevronRight, RefreshCw } from 'lucide-react'
import { api, type Series } from '../lib/api'
import { ago, num, short } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Trend } from '../components/Chart'
import { Button, Card, ErrorBox, Sk, SkCard, SkList, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'

const ATTENTION: Record<string, string> = {
  disputesOpen: 'Disputes to answer',
  depUnmatched: 'Deposits with no wallet',
  depFailed: 'Failed sends',
  cashoutRefundDue: 'Cash-out refunds due',
  cashoutStuck: 'Stuck cash-outs',
  onrampStuck: 'Stuck naira purchases',
  merchantsPending: 'Merchants to review',
  devPending: 'Developer access requests',
}
const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`

/** The last 7 days against the 7 before, as a percentage, or null when there is nothing to compare. */
function change(s: Series, v: (d: Series[number]) => number = (d) => d.n) {
  const vals = s.map(v)
  const now = vals.slice(-7).reduce((a, b) => a + b, 0)
  const before = vals.slice(-14, -7).reduce((a, b) => a + b, 0)
  return { now, pct: before ? Math.round(((now - before) / before) * 100) : null }
}

export default function Overview() {
  const { network } = useAdmin()
  const [days, setDays] = useState(30)
  const [metric, setMetric] = useState<'transfers' | 'wallets' | 'onramp' | 'cashout'>('transfers')
  const ov = useLoad(() => api.overview(), [])
  const st = useLoad(() => api.stats(days), [days])
  const recent = useLoad(() => api.browse('events', { limit: 8 }), [])
  const waiting = ov.data ? Object.entries(ov.data.attention).filter(([, n]) => n > 0) : []

  const kpis = st.data && ov.data
    ? [
        { label: 'Wallets', value: ov.data.counts.wallets.toLocaleString(), ...change(st.data.wallets), sub: 'new this week', to: '/r/users' },
        { label: 'Transfers', value: change(st.data.transfers).now.toLocaleString(), ...change(st.data.transfers), sub: 'this week', to: '/r/events' },
        { label: 'Naira bought', value: naira(change(st.data.onramp, (d) => Number(d.v ?? 0)).now), ...change(st.data.onramp, (d) => Number(d.v ?? 0)), sub: 'this week', to: '/r/onramp' },
        { label: 'Naira cashed out', value: naira(change(st.data.cashout, (d) => Number(d.v ?? 0)).now), ...change(st.data.cashout, (d) => Number(d.v ?? 0)), sub: 'this week', to: '/r/cashout' },
      ]
    : null
  const METRICS = { transfers: 'Transfers', wallets: 'New wallets', onramp: 'Naira bought', cashout: 'Naira cashed out' } as const

  return (
    <>
      <PageHead title="Overview" sub="How Klyro is doing, and the money it holds.">
        <Button onClick={() => (ov.reload(), st.reload(), recent.reload())}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error ? <ErrorBox error={ov.error} onRetry={ov.reload} /> : null}

      {/* The week in four numbers, against the week before. */}
      <div className="card grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-4 [&>*]:bg-panel">
        {kpis
          ? kpis.map((k) => (
              <Link key={k.label} to={k.to} className="block p-4 transition-colors hover:!bg-raise/60 sm:p-5">
                <p className="text-[13px] text-dim">{k.label}</p>
                <p className="mt-2 font-display text-[26px] leading-none font-semibold tracking-tight num">{k.value}</p>
                <p className="mt-2.5 flex items-center gap-1.5 text-xs text-dim">
                  {k.pct !== null && (
                    <span className={cx('inline-flex items-center font-semibold num', k.pct >= 0 ? 'text-mint' : 'text-bad')}>
                      {k.pct >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
                      {Math.abs(k.pct)}%
                    </span>
                  )}
                  {k.label === 'Wallets' ? `${k.now} ${k.sub}` : k.pct === null ? k.sub : 'vs last week'}
                </p>
              </Link>
            ))
          : Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="space-y-3 p-5">
                <Sk className="h-3 w-20" />
                <Sk className="h-7 w-24" />
                <Sk className="h-3 w-28" />
              </div>
            ))}
      </div>

      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card
          title={
            <div role="tablist" className="flex flex-wrap gap-1">
              {(Object.keys(METRICS) as (keyof typeof METRICS)[]).map((m) => (
                <button key={m} role="tab" aria-selected={metric === m} onClick={() => setMetric(m)} className={cx('rounded-md px-2.5 py-1 text-[13px]', metric === m ? 'bg-raise font-semibold text-fg' : 'font-normal text-dim hover:text-fg')}>
                  {METRICS[m]}
                </button>
              ))}
            </div>
          }
          aside={
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" className="h-8 rounded-md border border-line bg-panel px-2 text-[12px] text-dim focus:outline-none">
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={180}>180 days</option>
            </select>
          }
        >
          <div className="p-4 sm:p-5">
            {st.error ? (
              <ErrorBox error={st.error} onRetry={st.reload} />
            ) : !st.data ? (
              <Sk className="h-[250px] w-full rounded-lg" />
            ) : metric === 'onramp' || metric === 'cashout' ? (
              <Trend series={st.data[metric]} value={(d) => Number(d.v ?? 0)} format={naira} />
            ) : (
              <Trend series={st.data[metric]} />
            )}
          </div>
        </Card>

        <div className="space-y-4">
          <Card title="Needs a person" aside={waiting.length ? <Link to="/inbox" className="text-[12px] font-semibold text-acid-ink hover:underline">Open inbox</Link> : null}>
            {!ov.data ? (
              <SkList rows={2} avatar={false} />
            ) : !waiting.length ? (
              <p className="px-4 py-3.5 text-[13px] text-dim">Nothing is waiting.</p>
            ) : (
              <ul className="divide-y divide-line">
                {waiting.map(([k, n]) => (
                  <li key={k}>
                    <Link to={`/inbox?q=${k}`} className="flex items-center gap-3 px-4 py-2.5 text-[13px] hover:bg-raise/50">
                      <AlertTriangle className="size-3.5 shrink-0 text-acid-ink" />
                      <span className="flex-1">{ATTENTION[k] ?? k}</span>
                      <span className="font-semibold num">{n}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Treasury">
            {!ov.data ? (
              <SkList rows={2} avatar={false} />
            ) : (
              <ul className="divide-y divide-line">
                {Object.entries(ov.data.accounts).map(([key, a]) => {
                  const low = key === 'paymaster' && a?.xlm != null && Number(a.xlm) < ov.data!.thresholds.paymasterMinXlm
                  return (
                    <li key={key} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-[13px] font-semibold">{key === 'paymaster' ? 'Paymaster' : 'Deposit account'}</p>
                        {a && <Value k="address" v={a.address} network={network} />}
                      </div>
                      {!a ? (
                        <p className="mt-1 text-[13px] text-dim">Not set up.</p>
                      ) : a.exists === false ? (
                        <p className="mt-1 text-[13px] text-bad">Not on the network yet. Fund it.</p>
                      ) : (
                        <div className="mt-2 flex gap-6 text-[13px]">
                          <span className={cx('num', low && 'font-semibold text-bad')}>{num(a.xlm, 2)} XLM</span>
                          <span className="num">{num(a.usdc, 2)} USDC</span>
                        </div>
                      )}
                      {low && <p className="mt-1.5 text-xs text-bad">Below {ov.data!.thresholds.paymasterMinXlm} XLM: top it up so fees keep being paid.</p>}
                    </li>
                  )
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <Card className="mt-4" title="Latest transactions" aside={<Link to="/r/events" className="flex items-center gap-0.5 text-[12px] text-dim hover:text-fg">See all <ChevronRight className="size-3.5" /></Link>}>
        {recent.error ? (
          <ErrorBox error={recent.error} onRetry={recent.reload} />
        ) : !recent.data ? (
          <SkList rows={5} avatar={false} />
        ) : !recent.data.items.length ? (
          <p className="px-4 py-6 text-center text-[13px] text-dim">No transactions yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {recent.data.items.map((e) => (
              <li key={String(e.id)} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px] sm:grid-cols-[minmax(0,1fr)_9rem_7rem_5rem]">
                <span className="min-w-0 truncate font-medium">{String(e.title ?? e.kind)}</span>
                <Link to={`/users/${String(e.address)}`} className="hidden font-mono text-xs text-dim hover:text-fg sm:block">
                  {short(String(e.address ?? ''))}
                </Link>
                <span className="hidden sm:block">
                  <Value k="status" v={e.status} />
                </span>
                <span className="text-right text-xs text-dim">{ago(e.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {!ov.data && !ov.error && <SkCard className="mt-4" />}
    </>
  )
}
