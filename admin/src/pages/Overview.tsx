/** Overview page, the console's home: totals and daily charts, filtered by kind, chain and dates. */
import { useState } from 'react'
import { useAdmin } from '../lib/context'
import { CHAINS, chainName } from '../lib/format'
import { Link } from 'react-router-dom'
import { AlertTriangle, Check, ArrowDownToLine, ArrowRight, Banknote, Clock, MessageSquare, RefreshCw, Scale, Store } from 'lucide-react'
import { api } from '../lib/api'
import { ago, num } from '../lib/format'
import { Trend } from '../components/Chart'
import { Card, ErrorBox, Sk, SkList, cx, useLoad } from '../components/ui'
import { TxList } from '../components/TxList'

const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`

export default function Overview() {
  const [days, setDays] = useState(30)
  const [kind, setKind] = useState('')
  const [chain, setChain] = useState('')
  const [line, setLine] = useState<'ok' | 'failed' | 'rate'>('ok')
  const [range, setRange] = useState({ from: '', to: '' })
  const custom = days === 0
  const ov = useLoad(() => api.overview(), [])
  const ready = !custom || (!!range.from && !!range.to && range.from <= range.to)
  const m = useLoad(() => api.metrics(days || 30, kind, custom && ready ? range.from : '', custom && ready ? range.to : '', chain), [days, kind, chain, range.from, range.to])
  const h = useLoad(() => api.health(), [])
  const recent = useLoad(() => api.transactions({ limit: 10 }), [])
  const d = m.data
  const at = (p: 'now' | 'before') => {
    const t = d?.totals.find((x) => x.p === p)
    const sum = (k: 'bought' | 'cashed') => Number(d?.naira.find((x) => x.p === p && x.k === k)?.total ?? 0)
    const ok = t?.ok ?? 0
    const failed = t?.failed ?? 0
    return { ok, failed, active: t?.active ?? 0, rate: ok + failed ? (ok / (ok + failed)) * 100 : null, bought: sum('bought'), cashed: sum('cashed'), fees: Number(d?.fees.find((x) => x.p === p)?.total ?? 0) }
  }
  const now = at('now')
  const before = at('before')
  const assets = [...new Set(d?.volume.filter((v) => v.p === 'now').map((v) => v.asset))]
  const vol = (p: string, a: string) => Number(d?.volume.find((v) => v.p === p && v.asset === a)?.total ?? 0)
  const daily = (ok: number, failed: number) => (line === 'ok' ? ok : line === 'failed' ? failed : ok + failed ? Math.round((ok / (ok + failed)) * 1000) / 10 : 0)
  const series = (d?.series ?? []).map((x) => ({ day: x.day, n: daily(x.ok, x.failed) }))
  const previous = (d?.series ?? []).map((x) => daily(x.ok_before, x.failed_before))
  const down = h.data?.checks.filter((c) => c.state !== 'operational') ?? []

  const { network } = useAdmin()
  const count = (k: string) => ov.data?.attention[k] ?? 0
  /** Change on the period before, or nothing when there was no earlier period. */
  const delta = (n: number, was: number): Change => (was ? Math.round(((n - was) / was) * 100) : null)
  const figures: Figure[] = [
    { label: 'Successful transactions', value: now.ok.toLocaleString(), change: delta(now.ok, before.ok), to: '/transactions?state=settled' },
    { label: 'Success rate', value: now.rate === null ? '—' : `${now.rate.toFixed(1)}%`, note: now.failed ? `${now.failed.toLocaleString()} failed` : 'None failed', to: '/transactions?state=failed' },
    { label: 'Active wallets', value: now.active.toLocaleString(), change: delta(now.active, before.active), note: `of ${(ov.data?.counts.wallets ?? 0).toLocaleString()} created`, to: '/r/users' },
    { label: 'Fees earned', value: num(now.fees, 2), unit: 'USDC', change: delta(now.fees, before.fees), to: '/treasury' },
  ]
  const moved: Figure[] = [
    { label: 'Naira bought', value: naira(now.bought), change: delta(now.bought, before.bought), to: '/transactions/deposits?type=purchase' },
    { label: 'Naira cashed out', value: naira(now.cashed), change: delta(now.cashed, before.cashed), to: '/transactions/deposits?type=cashout' },
    ...assets.map((a) => ({ label: `${a} sent`, value: num(vol('now', a), 2), change: delta(vol('now', a), vol('before', a)) })),
  ]
  const queues = [
    { to: '/r/disputes', key: 'disputesOpen', label: 'Disputes', icon: Scale, note: 'People saying a payment went wrong' },
    { to: '/r/support', key: 'supportOpen', label: 'Support', icon: MessageSquare, note: 'Waiting for a reply' },
    { to: '/inbox?q=depUnmatched', key: 'depUnmatched', label: 'Unmatched deposits', icon: ArrowDownToLine, note: 'Money with no wallet' },
    { to: '/inbox?q=cashoutStuck', key: 'cashoutStuck', label: 'Stuck cash-outs', icon: Banknote, note: 'Open for over an hour' },
    { to: '/inbox?q=pendingLate', key: 'pendingLate', label: 'Slow transactions', icon: Clock, note: 'Pending over 15 minutes' },
    { to: '/inbox?q=merchantsPending', key: 'merchantsPending', label: 'Merchants to review', icon: Store, note: 'Asking to be verified' },
  ]

  const waiting = queues.filter((q) => count(q.key))
  const idle = queues.filter((q) => !count(q.key))
  const period = custom ? (ready ? `${range.from} to ${range.to}` : 'Pick two dates') : `Last ${PERIODS.find(([n]) => n === days)?.[2]}`

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div>
          <h1 className="font-display text-[28px] leading-tight font-semibold tracking-tight">Overview</h1>
          <p className="mt-1 text-sm text-dim">
            {period}
            {network && <span className="capitalize"> · {network}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Period" className="flex h-9 items-center rounded-lg bg-raise p-0.5">
            {PERIODS.map(([n, label]) => (
              <button key={n} aria-pressed={days === n} onClick={() => setDays(n)} className={cx('h-full rounded-md px-2.5 text-[13px] font-medium transition-colors', days === n ? 'bg-panel text-fg shadow-[var(--k-shadow-1)]' : 'text-dim hover:text-fg')}>
                {label}
              </button>
            ))}
          </div>
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Transaction type" className={PICK}>
            <option value="">All types</option>
            <option value="transfer">Transfers</option>
            <option value="deposit">Deposits</option>
            <option value="cashout">Cash-outs</option>
            <option value="bill">Bills</option>
            <option value="swap">Swaps</option>
            <option value="bridge">Cross-chain</option>
          </select>
          <select value={chain} onChange={(e) => setChain(e.target.value)} aria-label="Chain" className={PICK}>
            <option value="">All chains</option>
            {CHAINS.map((c) => (
              <option key={c} value={c}>
                {chainName(c)}
              </option>
            ))}
          </select>
          <button aria-label="Refresh" title="Refresh" onClick={() => (ov.reload(), m.reload(), h.reload(), recent.reload())} className="grid size-9 place-items-center rounded-lg border border-line bg-panel text-dim hover:text-fg">
            <RefreshCw className="size-4" />
          </button>
        </div>
      </div>
      {custom && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 text-sm text-dim">
          <input type="date" aria-label="From" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} className={PICK} />
          to
          <input type="date" aria-label="To" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} className={PICK} />
        </div>
      )}

      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {m.error && <ErrorBox error={m.error} onRetry={m.reload} />}

      {!!down.length && (
        <div role="status" className="mt-6 flex flex-wrap items-center gap-3 rounded-xl bg-warn/10 px-5 py-3.5 text-warn ring-1 ring-warn/30">
          <AlertTriangle className="size-5" />
          <p className="min-w-0 flex-1">
            <b>{down.map((c) => c.name).join(', ')}</b> {down.length === 1 ? 'is' : 'are'} having trouble. {down[0]!.detail}
          </p>
          <Link to="/system" className="text-sm font-semibold underline">
            Open server logs
          </Link>
        </div>
      )}

      {!d || !ov.data ? (
        <>
          <Sk className="mt-6 h-36 w-full rounded-2xl" />
          <Sk className="mt-3 h-20 w-full rounded-2xl" />
        </>
      ) : (
        <>
          <div className="tiles mt-6 grid-cols-2 lg:grid-cols-4">
            {figures.map((f) => (
              <Tile key={f.label} f={f} big />
            ))}
          </div>
          <div className="tiles mt-3 grid-cols-2 lg:grid-cols-4">
            {moved.map((f) => (
              <Tile key={f.label} f={f} />
            ))}
          </div>
        </>
      )}

      <div className="mt-6 grid items-start gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Card
          title="Transactions by day"
          aside={
            <span role="group" aria-label="Line" className="flex h-8 items-center rounded-lg bg-raise p-0.5">
              {(['ok', 'failed', 'rate'] as const).map((k) => (
                <button key={k} aria-pressed={line === k} onClick={() => setLine(k)} className={cx('h-full rounded-md px-2.5 text-[13px] font-medium', line === k ? 'bg-panel text-fg shadow-[var(--k-shadow-1)]' : 'text-dim hover:text-fg')}>
                  {k === 'ok' ? 'Successful' : k === 'failed' ? 'Failed' : 'Success rate'}
                </button>
              ))}
            </span>
          }
        >
          <div className="p-5 sm:px-6">{d ? <Trend series={series} previous={previous} height={280} format={(n) => (line === 'rate' ? `${n}%` : n.toLocaleString())} /> : <Sk className="h-72 w-full" />}</div>
        </Card>

        <Card title="Needs attention" aside={<Link to="/inbox" className="text-sm font-semibold text-acid-ink hover:underline">Open inbox</Link>}>
          {!ov.data ? (
            <SkList rows={4} />
          ) : (
            <>
              {waiting.length ? (
                <ul className="divide-y divide-line">
                  {waiting.map((q) => (
                    <li key={q.key}>
                      <Link to={q.to} className="group flex items-center gap-3.5 px-5 py-3.5 hover:bg-raise/60">
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-warn/12 text-warn">
                          <q.icon className="size-[17px]" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold">{q.label}</span>
                          <span className="block truncate text-sm text-dim">{q.note}</span>
                        </span>
                        <span className="font-display text-xl font-semibold num">{count(q.key)}</span>
                        <ArrowRight className="size-4 text-faint transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex items-center gap-3 px-5 py-5">
                  <span className="grid size-9 place-items-center rounded-lg bg-mint/10 text-mint">
                    <Check className="size-[18px]" />
                  </span>
                  <p className="text-dim">Nothing is waiting for a person.</p>
                </div>
              )}
              {!!idle.length && (
                <div className="border-t border-line px-5 py-3">
                  <p className="text-xs font-medium text-faint">All clear</p>
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">
                    {idle.map((q) => (
                      <li key={q.key}>
                        <Link to={q.to} className="flex h-7 items-center gap-1.5 rounded-md bg-raise/70 px-2 text-xs text-dim hover:text-fg">
                          <q.icon className="size-3.5 text-faint" />
                          {q.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Card title="Latest activity" aside={<Link to="/transactions" className="text-sm font-semibold text-acid-ink hover:underline">All transactions</Link>}>
          {recent.error ? <ErrorBox error={recent.error} onRetry={recent.reload} /> : !recent.data ? <SkList rows={6} avatar={false} /> : <TxList items={recent.data.items} changed={recent.reload} />}
        </Card>
        <Card title="System health" aside={h.data && <span className="text-sm text-dim">Checked {ago(h.data.checkedAt)}</span>}>
          {h.error ? (
            <ErrorBox error={h.error} onRetry={h.reload} />
          ) : !h.data ? (
            <SkList rows={5} />
          ) : (
            <ul className="divide-y divide-line">
              {h.data.checks.map((c) => (
                <li key={c.name} className="flex items-center gap-3 px-5 py-2.5">
                  <span className={cx('size-2 shrink-0 rounded-full', c.state === 'down' ? 'bg-dot-bad' : c.state === 'degraded' ? 'bg-dot-warn' : 'bg-dot-ok')} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium" title={c.detail}>
                    {c.name}
                  </span>
                  <span className={cx('shrink-0 text-xs', c.state === 'down' ? 'font-semibold text-bad' : c.state === 'degraded' ? 'font-semibold text-warn' : 'text-faint')}>{c.state === 'operational' ? c.detail : c.state}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  )
}

type Change = number | null
type Figure = { label: string; value: string; unit?: string; change?: Change; note?: string; to?: string }

/** One figure: label, value, and its change on the period before when there was one. */
function Tile({ f, big }: { f: Figure; big?: boolean }) {
  const body = (
    <>
      <p className={cx('text-dim', big ? 'text-sm' : 'text-[13px]')}>{f.label}</p>
      <p className={cx('mt-1.5 flex items-baseline gap-1.5 font-display font-semibold tracking-tight [overflow-wrap:anywhere] num', big ? 'text-[clamp(1.5rem,5vw,2rem)] leading-none' : 'text-xl leading-tight')}>
        {f.value}
        {f.unit && <span className="text-sm font-medium text-dim">{f.unit}</span>}
      </p>
      {(f.change != null || f.note) && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dim">
          {f.change != null && (
            <span className={cx('rounded px-1.5 py-0.5 font-semibold num', f.change > 0 ? 'bg-mint/10 text-mint' : f.change < 0 ? 'bg-bad/10 text-bad' : 'bg-raise')}>
              {f.change > 0 ? '+' : ''}
              {f.change}%
            </span>
          )}
          {f.note}
        </p>
      )}
    </>
  )
  const pad = big ? 'p-4 sm:p-5' : 'px-4 py-3 sm:px-5'
  return f.to ? (
    <Link to={f.to} className={cx(pad, 'transition-colors hover:!bg-raise/40')}>
      {body}
    </Link>
  ) : (
    <div className={pad}>{body}</div>
  )
}

const PICK = 'h-9 rounded-lg bg-panel px-2.5 text-sm ring-1 ring-inset ring-line'
const PERIODS: [number, string, string][] = [[1, '24h', '24 hours'], [7, '7d', '7 days'], [30, '30d', '30 days'], [90, '90d', '90 days'], [180, '6m', '6 months'], [0, 'Custom', '']]

