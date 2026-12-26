/** Overview page, the console's home: totals and daily charts, filtered by kind, chain and dates. */
import { useState } from 'react'
import { useAdmin } from '../lib/context'
import { CHAINS, chainName } from '../lib/format'
import { Link } from 'react-router-dom'
import { AlertTriangle, Check, ArrowDownToLine, Banknote, Clock, MessageSquare, RefreshCw, Scale, Store } from 'lucide-react'
import { api } from '../lib/api'
import { ago, num } from '../lib/format'
import { Trend } from '../components/Chart'
import { NairaFlow } from '../components/Flow'
import { TokenLogo } from '../components/TokenLogo'
import { Card, ErrorBox, Sk, SkList, cx, useLoad } from '../components/ui'
import { TxList } from '../components/TxList'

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
  const coins = assets.map((a) => ({ a, now: vol('now', a), change: delta(vol('now', a), vol('before', a)) })).sort((x, y) => y.now - x.now)
  const queues = [
    { to: '/r/disputes', key: 'disputesOpen', label: 'Disputes', icon: Scale, note: 'People saying a payment went wrong' },
    { to: '/r/support', key: 'supportOpen', label: 'Support', icon: MessageSquare, note: 'Waiting for a reply' },
    { to: '/inbox?q=depUnmatched', key: 'depUnmatched', label: 'Unmatched deposits', icon: ArrowDownToLine, note: 'Money with no wallet' },
    { to: '/inbox?q=cashoutStuck', key: 'cashoutStuck', label: 'Stuck cash-outs', icon: Banknote, note: 'Open for over an hour' },
    { to: '/inbox?q=pendingLate', key: 'pendingLate', label: 'Slow transactions', icon: Clock, note: 'Pending over 15 minutes' },
    { to: '/inbox?q=merchantsPending', key: 'merchantsPending', label: 'Merchants to review', icon: Store, note: 'Asking to be verified' },
  ]

  const waiting = queues.filter((q) => count(q.key))
  const period = custom ? (ready ? `${range.from} to ${range.to}` : 'Pick two dates') : `Last ${PERIODS.find(([n]) => n === days)?.[2]}`

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-5">
        <div>
          <h1 className="font-display text-[28px] leading-[1.15] font-semibold tracking-[-0.03em] sm:text-4xl">Overview</h1>
          <p className="mt-2.5 text-[15px] text-dim">
            {period}
            {network && network !== 'mainnet' && `, on ${network}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Period" className="flex h-10 items-center rounded-full bg-raise p-1">
            {PERIODS.map(([n, label]) => (
              <button key={n} aria-pressed={days === n} onClick={() => setDays(n)} className={cx('h-full rounded-full px-3 text-sm font-medium transition-colors', days === n ? 'bg-panel text-fg shadow-[var(--k-shadow-1)]' : 'text-dim hover:text-fg')}>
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
          <button aria-label="Refresh" title="Refresh" onClick={() => (ov.reload(), m.reload(), h.reload(), recent.reload())} className="grid size-10 place-items-center rounded-full bg-raise text-fg hover:bg-line-strong">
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

      {ov.data &&
        (waiting.length ? (
          <ul aria-label="Waiting for a person" className="mt-7 flex flex-wrap gap-2.5">
            {waiting.map((q) => (
              <li key={q.key}>
                <Link to={q.to} title={q.note} className="flex h-12 items-center gap-3 rounded-full bg-panel pr-5 pl-1.5 text-[15px] font-medium ring-1 ring-line hover:ring-line-strong">
                  <span className="grid size-9 place-items-center rounded-full bg-acid font-bold text-on-acid num">{count(q.key)}</span>
                  {q.label}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-7 flex items-center gap-2.5 text-[15px] text-dim">
            <Check className="size-5 text-mint" /> Nothing is waiting for a person.
          </p>
        ))}

      {!d || !ov.data ? (
        <Sk className="mt-6 h-[34rem] w-full !rounded-3xl" />
      ) : (
        <section aria-label="Payments and naira" className="night mt-6 overflow-hidden">
          <div className="grid lg:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="min-w-0 p-6 sm:p-8">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-[15px] text-dim">Payments that went through</p>
                  <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Link to="/transactions?state=settled" className="text-5xl leading-none font-semibold tracking-[-0.04em] num hover:text-acid sm:text-[64px]">
                      {now.ok.toLocaleString()}
                    </Link>
                    <Delta v={delta(now.ok, before.ok)} />
                  </p>
                </div>
                <div role="group" aria-label="Line" className="flex h-9 items-center rounded-full bg-raise p-1">
                  {(['ok', 'failed', 'rate'] as const).map((k) => (
                    <button key={k} aria-pressed={line === k} onClick={() => setLine(k)} className={cx('h-full rounded-full px-3 text-sm font-medium transition-colors', line === k ? 'bg-fg text-ink' : 'text-dim hover:text-fg')}>
                      {k === 'ok' ? 'Done' : k === 'failed' ? 'Failed' : 'Rate'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-7">
                <Trend series={series} previous={previous} height={220} format={(n) => (line === 'rate' ? `${n}%` : n.toLocaleString())} />
              </div>
            </div>
            <dl className="grid grid-cols-2 border-t border-line lg:grid-cols-1 lg:border-t-0 lg:border-l">
              <Figure to="/transactions?state=failed" label="Success rate" value={now.rate === null ? 'None yet' : `${now.rate.toFixed(1)}%`} note={now.failed ? `${now.failed.toLocaleString()} failed` : 'None failed'} />
              <Figure to="/r/users" label="Active wallets" value={now.active.toLocaleString()} note={`of ${ov.data.counts.wallets.toLocaleString()} made`} change={delta(now.active, before.active)} />
              <Figure to="/r/users" label="New wallets" value={ov.data.counts.wallets7d.toLocaleString()} note="in the last 7 days" />
              <Figure to="/treasury" label="Fees earned" value={`$${num(now.fees, 2)}`} note="in USDC" change={delta(now.fees, before.fees)} />
            </dl>
          </div>
          <div className="border-t border-line p-6 sm:p-8">
            <NairaFlow bought={now.bought} cashed={now.cashed} />
          </div>
        </section>
      )}

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <Card title="Latest activity" aside={<Link to="/transactions" className={MORE}>All transactions</Link>}>
          {recent.error ? <ErrorBox error={recent.error} onRetry={recent.reload} /> : !recent.data ? <SkList rows={6} /> : <TxList items={recent.data.items} changed={recent.reload} />}
        </Card>
        <div className="grid min-w-0 gap-6 md:grid-cols-2 xl:grid-cols-1">
          <Card title="Coins sent" aside={<Link to="/treasury" className={MORE}>Treasury</Link>}>
            {!d ? (
              <SkList rows={3} />
            ) : !coins.length ? (
              <p className="px-5 pt-1 pb-6 text-sm text-dim">No coins were sent in this period.</p>
            ) : (
              <ul className="px-5 pb-3">
                {coins.map((c) => (
                  <li key={c.a} className="flex items-center gap-3.5 py-2.5">
                    <TokenLogo symbol={c.a} className="size-10" />
                    <span className="flex-1 text-[15px] font-medium">{c.a}</span>
                    <span className="text-right">
                      <span className="block text-lg leading-tight font-semibold num">{num(c.now, 2)}</span>
                      <Delta v={c.change} small />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="System health" aside={h.data && <span className="text-sm text-dim">{ago(h.data.checkedAt)}</span>}>
            {h.error ? (
              <ErrorBox error={h.error} onRetry={h.reload} />
            ) : !h.data ? (
              <SkList rows={5} />
            ) : (
              <ul className="px-5 pb-4">
                {h.data.checks.map((c) => (
                  <li key={c.name} className="flex items-center gap-3 py-2">
                    <span className={cx('size-2.5 shrink-0 rounded-full', c.state === 'down' ? 'bg-dot-bad' : c.state === 'degraded' ? 'bg-dot-warn' : 'bg-dot-ok')} />
                    <span className="min-w-0 flex-1 truncate font-medium" title={c.detail}>
                      {c.name}
                    </span>
                    <span className={cx('max-w-[55%] shrink-0 truncate text-sm', c.state === 'down' ? 'font-semibold text-bad' : c.state === 'degraded' ? 'font-semibold text-warn' : 'text-dim')}>{c.state === 'operational' ? c.detail : c.state}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  )
}

type Change = number | null
const MORE = 'text-sm font-semibold text-acid-ink hover:underline'

/** The change on the period before; nothing when there was no earlier period. */
export function Delta({ v, small }: { v: Change; small?: boolean }) {
  if (v === null) return null
  return (
    <span className={cx('font-semibold num', small ? 'text-xs' : 'text-base', v > 0 ? 'text-mint' : v < 0 ? 'text-bad' : 'text-dim')}>
      {v > 0 ? '+' : ''}
      {v}%<span className="sr-only"> on the period before</span>
    </span>
  )
}

/** One figure in the dark panel. */
function Figure({ label, value, note, change = null, to }: { label: string; value: string; note: string; change?: Change; to: string }) {
  return (
    <Link to={to} className="flex min-w-0 flex-col justify-center border-line p-5 transition-colors odd:border-r hover:bg-raise/60 [&:nth-child(n+3)]:border-t sm:px-7 lg:border-t lg:odd:border-r-0 lg:first:border-t-0">
      <dt className="text-sm text-dim">{label}</dt>
      <dd className="mt-1.5 text-2xl leading-none font-semibold tracking-tight num sm:text-[28px]">{value}</dd>
      <dd className="mt-2 flex flex-wrap gap-x-2 text-xs text-dim">
        <Delta v={change} small />
        {note}
      </dd>
    </Link>
  )
}

const PICK = 'h-10 rounded-full bg-raise px-4 text-sm font-medium'
const PERIODS: [number, string, string][] = [[1, '24h', '24 hours'], [7, '7d', '7 days'], [30, '30d', '30 days'], [90, '90d', '90 days'], [180, '6m', '6 months'], [0, 'Custom', '']]

