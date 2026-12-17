/** Overview page, the console's home: totals and daily charts, filtered by kind, chain and dates. */
import { useState } from 'react'
import { useAdmin } from '../lib/context'
import { CHAINS, chainName } from '../lib/format'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowDownToLine, ArrowRight, Banknote, Clock, MessageSquare, RefreshCw, Scale, Store } from 'lucide-react'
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

  const { email } = useAdmin()
  const hour = new Date().getHours()
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const name = (email?.split(/[@.]/)[0] ?? '').replace(/^./, (c) => c.toUpperCase())
  const count = (k: string) => ov.data?.attention[k] ?? 0
  const delta = (n: number, was: number) => (was ? `${n >= was ? '+' : ''}${Math.round(((n - was) / was) * 100)}% on the period before` : 'No earlier period yet')
  const figures: { label: string; value: string; sub: string; to?: string }[] = [
    { label: 'Successful transactions', value: now.ok.toLocaleString(), sub: delta(now.ok, before.ok), to: '/transactions?state=settled' },
    { label: 'Success rate', value: now.rate === null ? '—' : `${now.rate.toFixed(1)}%`, sub: `${now.failed.toLocaleString()} failed`, to: '/transactions?state=failed' },
    { label: 'Active wallets', value: now.active.toLocaleString(), sub: delta(now.active, before.active), to: '/r/users' },
    { label: 'All wallets', value: (ov.data?.counts.wallets ?? 0).toLocaleString(), sub: 'Created on Klyro', to: '/r/users' },
    ...assets.map((a) => ({ label: `${a} sent`, value: num(vol('now', a), 2), sub: delta(vol('now', a), vol('before', a)) })),
    { label: 'Naira bought', value: naira(now.bought), sub: delta(now.bought, before.bought), to: '/transactions/deposits?type=purchase' },
    { label: 'Naira cashed out', value: naira(now.cashed), sub: delta(now.cashed, before.cashed), to: '/transactions/deposits?type=cashout' },
    { label: 'Fees earned', value: `${num(now.fees, 2)} USDC`, sub: delta(now.fees, before.fees), to: '/treasury' },
  ]
  const queues = [
    { to: '/r/disputes', key: 'disputesOpen', label: 'Disputes', icon: Scale, note: 'People saying a payment went wrong' },
    { to: '/r/support', key: 'supportOpen', label: 'Support', icon: MessageSquare, note: 'Waiting for a reply' },
    { to: '/inbox?q=depUnmatched', key: 'depUnmatched', label: 'Unmatched deposits', icon: ArrowDownToLine, note: 'Money with no wallet' },
    { to: '/inbox?q=cashoutStuck', key: 'cashoutStuck', label: 'Stuck cash-outs', icon: Banknote, note: 'Open for over an hour' },
    { to: '/inbox?q=pendingLate', key: 'pendingLate', label: 'Slow transactions', icon: Clock, note: 'Pending over 15 minutes' },
    { to: '/inbox?q=merchantsPending', key: 'merchantsPending', label: 'Merchants to review', icon: Store, note: 'Asking to be verified' },
  ]

  return (
    <>
      <p className="text-dim">{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-display text-[28px] font-semibold tracking-tight">
          {hello}
          {name && `, ${name}`}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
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
        <div role="group" aria-label="Period" className="flex h-9 items-center rounded-full bg-panel p-0.5 ring-1 ring-inset ring-line">
          {PERIODS.map(([n, label]) => (
            <button key={n} aria-pressed={days === n} onClick={() => setDays(n)} className={cx('h-full rounded-full px-3 text-[13px]', days === n ? 'bg-acid font-semibold text-on-acid' : 'text-dim hover:text-fg')}>
              {label}
            </button>
          ))}
        </div>
        {custom && (
          <>
            <input type="date" aria-label="From" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} className={PICK} />
            <input type="date" aria-label="To" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} className={PICK} />
          </>
        )}
        <button aria-label="Refresh" title="Refresh" onClick={() => (ov.reload(), m.reload(), h.reload(), recent.reload())} className="grid size-9 place-items-center rounded-full border border-line bg-panel text-dim hover:text-fg">
          <RefreshCw className="size-4" />
        </button>
        </div>
      </div>

      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {m.error && <ErrorBox error={m.error} onRetry={m.reload} />}

      {!!down.length && (
        <div role="status" className="mt-6 flex flex-wrap items-center gap-3 rounded-2xl bg-warn/10 px-5 py-4 text-warn ring-1 ring-warn/30">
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
        <Sk className="mt-6 h-56 w-full rounded-3xl" />
      ) : (
        <div className="tiles mt-6 grid-cols-2 md:grid-cols-4">
          {figures.map((f, i) => {
            const body = (
              <>
                <p className="text-sm text-dim">{f.label}</p>
                <p className="mt-1 font-display text-[clamp(1.25rem,6vw,1.75rem)] font-semibold tracking-tight [overflow-wrap:anywhere] num">{f.value}</p>
                <p className="text-sm text-dim">{f.sub}</p>
              </>
            )
            // The last tile takes whatever is left of its row, so no gap shows.
            const span = i === figures.length - 1 ? cx(figures.length % 2 === 1 && 'col-span-2', ['md:col-span-1', 'md:col-span-4', 'md:col-span-3', 'md:col-span-2'][figures.length % 4]) : ''
            return f.to ? (
              <Link key={f.label} to={f.to} className={cx('p-4 hover:!bg-ink sm:p-5', span)}>
                {body}
              </Link>
            ) : (
              <div key={f.label} className={cx('p-4 sm:p-5', span)}>
                {body}
              </div>
            )
          })}
        </div>
      )}

      <h2 className="mt-10 font-display text-xl font-semibold">Work queues</h2>
      <ul className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
        {queues.map((q) => (
          <li key={q.key}>
            <Link to={q.to} className="group flex h-full flex-col card p-4 transition sm:p-5-colors hover:!border-acid">
              <span className="flex items-center justify-between">
                <span className={cx('grid size-10 place-items-center rounded-xl', count(q.key) ? 'bg-warn/12 text-warn' : 'bg-ink')}>
                  <q.icon className="size-[18px]" />
                </span>
                <ArrowRight className="size-[18px] text-dim transition-transform group-hover:translate-x-0.5" />
              </span>
              <span className="mt-3 font-display text-3xl font-semibold tracking-tight num sm:mt-4 sm:text-[32px]">{count(q.key)}</span>
              <span className="font-semibold">{q.label}</span>
              <span className="mt-1 hidden text-sm text-dim sm:block">{q.note}</span>
            </Link>
          </li>
        ))}
      </ul>

      <div className="mt-6 grid items-start gap-5 xl:grid-cols-[1.3fr_1fr]">
        <Card
          title="Transactions by day"
          aside={
            <span className="flex gap-1">
              {(['ok', 'failed', 'rate'] as const).map((k) => (
                <button key={k} aria-pressed={line === k} onClick={() => setLine(k)} className={cx('h-8 rounded-full px-3 text-sm font-semibold ring-1 ring-inset', line === k ? 'bg-acid text-on-acid ring-acid' : 'ring-line hover:ring-dim')}>
                  {k === 'ok' ? 'Successful' : k === 'failed' ? 'Failed' : 'Success rate'}
                </button>
              ))}
            </span>
          }
        >
          <div className="p-5 sm:px-6">{d ? <Trend series={series} previous={previous} height={280} format={(n) => (line === 'rate' ? `${n}%` : n.toLocaleString())} /> : <Sk className="h-72 w-full" />}</div>
        </Card>
        <Card title="System health" aside={h.data && <span className="text-sm text-dim">Checked {ago(h.data.checkedAt)}</span>}>
          {h.error ? (
            <ErrorBox error={h.error} onRetry={h.reload} />
          ) : !h.data ? (
            <SkList rows={5} />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {h.data.checks.map((c) => (
                <li key={c.name} className="flex items-center gap-4 px-5 py-3 sm:px-6">
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{c.name}</span>
                    <span className="block truncate text-sm text-dim" title={c.detail}>
                      {c.detail}
                    </span>
                  </span>
                  <span className={cx('flex items-center gap-1.5 text-sm font-semibold capitalize', c.state === 'down' ? 'text-bad' : c.state === 'degraded' ? 'text-warn' : 'text-mint')}>
                    <span className={cx('size-2.5 rounded-full ring-[3px]', c.state === 'down' ? 'bg-dot-bad ring-dot-bad/25' : c.state === 'degraded' ? 'bg-dot-warn ring-dot-warn/25' : 'bg-dot-ok ring-dot-ok/25')} />
                    {c.state}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-5">
        <Card title="Latest activity" aside={<Link to="/transactions" className="text-sm font-semibold text-acid-ink hover:underline">All transactions</Link>}>
          {recent.error ? <ErrorBox error={recent.error} onRetry={recent.reload} /> : !recent.data ? <SkList rows={6} avatar={false} /> : <TxList items={recent.data.items} changed={recent.reload} />}
        </Card>
      </div>
    </>
  )
}

const PICK = 'h-9 rounded-full bg-panel px-3 text-sm ring-1 ring-inset ring-line'
const PERIODS: [number, string][] = [[1, '24h'], [7, '7d'], [30, '30d'], [90, '90d'], [180, '6m'], [0, 'Custom']]

