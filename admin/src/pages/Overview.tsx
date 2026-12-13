import { useState, type ReactNode } from 'react'
import { CHAINS, chainName } from '../lib/format'
import { Link } from 'react-router-dom'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { api } from '../lib/api'
import { ago, num } from '../lib/format'
import { Trend } from '../components/Chart'
import { ErrorBox, Sk, SkList, cx, useLoad } from '../components/ui'
import { TxList } from '../components/TxList'
import { PageHead } from './Shell'

const ATTENTION: Record<string, string> = {
  supportOpen: 'Support messages',
  pendingLate: 'Slow transactions',
  webhooksDead: 'Failed webhooks',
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
  const waiting = ov.data ? Object.entries(ov.data.attention).filter(([, n]) => n > 0) : []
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

  return (
    <>
      <PageHead title="Overview" sub="Money moving through Klyro, and whether it is arriving.">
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
        <div role="group" aria-label="Period" className="flex h-9 items-center rounded-full border border-line bg-panel p-0.5">
          {PERIODS.map(([n, label]) => (
            <button key={n} aria-pressed={days === n} onClick={() => setDays(n)} className={cx('h-full rounded-full px-3 text-[13px]', days === n ? 'bg-fg font-semibold text-ink' : 'text-dim hover:text-fg')}>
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
      </PageHead>

      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {m.error && <ErrorBox error={m.error} onRetry={m.reload} />}

      {!!waiting.length && (
        <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]">
          <span className="flex items-center gap-2 font-semibold">
            <span className="size-2 rounded-full bg-acid" /> Waiting on you
          </span>
          {waiting.map(([k, n]) => (
            <Link key={k} to={`/inbox?q=${k}`} className="group flex items-center gap-1 text-dim hover:text-fg">
              <b className="text-fg num">{n}</b> {(ATTENTION[k] ?? k).toLowerCase()}
              <ChevronRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
            </Link>
          ))}
        </div>
      )}

      {!d || !ov.data ? (
        <Sk className="h-[28rem] w-full rounded-3xl" />
      ) : (
        <section className="overflow-hidden rounded-3xl border border-line bg-panel shadow-[var(--k-shadow-1)]">
          <div className="grid grid-cols-2 divide-line border-b border-line lg:grid-cols-4 lg:divide-x">
            <Metric label="Successful" value={now.ok.toLocaleString()} now={now.ok} before={before.ok} on={line === 'ok'} pick={() => setLine('ok')} />
            <Metric label="Success rate" value={now.rate === null ? '—' : `${now.rate.toFixed(1)}%`} now={now.rate ?? 0} before={before.rate ?? 0} on={line === 'rate'} pick={() => setLine('rate')} />
            <Metric label="Failed" value={now.failed.toLocaleString()} now={now.failed} before={before.failed} lowerIsBetter on={line === 'failed'} pick={() => setLine('failed')} />
            <Metric label="Active wallets" value={now.active.toLocaleString()} now={now.active} before={before.active} note={`of ${ov.data.counts.wallets.toLocaleString()} wallets`} />
          </div>
          <div className="px-5 pt-6 pb-4 sm:px-7">
            <Trend series={series} previous={previous} height={260} format={(n) => (line === 'rate' ? `${n}%` : n.toLocaleString())} />
          </div>
        </section>
      )}

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <Panel title="Latest activity" aside={<Link to="/transactions" className="flex items-center gap-0.5 text-[13px] text-dim hover:text-fg">All transactions <ChevronRight className="size-3.5" /></Link>}>
          {recent.error ? <ErrorBox error={recent.error} onRetry={recent.reload} /> : !recent.data ? <SkList rows={6} avatar={false} /> : <TxList items={recent.data.items} changed={recent.reload} />}
        </Panel>

        <div className="space-y-5">
          <Panel title="Money moved">
            {!d ? (
              <SkList rows={5} avatar={false} />
            ) : (
              <dl className="px-6 pb-3">
                {assets.map((a) => (
                  <Money key={a} label={`${a} sent`} value={num(vol('now', a), 2)} unit={a} />
                ))}
                <Money label="Naira bought" value={naira(now.bought)} />
                <Money label="Naira cashed out" value={naira(now.cashed)} />
                <Money label="Fees earned" value={num(now.fees, 2)} unit="USDC" />
              </dl>
            )}
          </Panel>

          <Panel title="System health" aside={h.data && <span className="text-xs text-dim">Checked {ago(h.data.checkedAt)}</span>}>
            {h.error ? (
              <ErrorBox error={h.error} onRetry={h.reload} />
            ) : !h.data ? (
              <Sk className="mx-6 mb-6 h-10" />
            ) : (
              <div className="px-6 pb-5 text-[13px]">
                <p className="flex items-center gap-2 font-semibold">
                  <span className={cx('size-2 rounded-full', down.length ? 'bg-warn' : 'bg-mint')} />
                  {down.length ? `${down.length} of ${h.data.checks.length} need a look` : `All ${h.data.checks.length} services are working`}
                </p>
                {down.map((c) => (
                  <p key={c.name} className="mt-2 border-l-2 border-warn pl-3">
                    <b>{c.name}</b> {c.state}
                    <span className="block text-xs text-dim">{c.detail}</span>
                  </p>
                ))}
                <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-dim">
                  {h.data.checks.map((c) => (
                    <li key={c.name} title={c.detail} className="flex min-w-0 items-center gap-2">
                      <span className={cx('size-1.5 shrink-0 rounded-full', c.state === 'down' ? 'bg-bad' : c.state === 'degraded' ? 'bg-warn' : 'bg-mint')} />
                      <span className="truncate">{c.name}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Panel>
        </div>
      </div>
    </>
  )
}

const PICK = 'h-9 rounded-full border border-line bg-panel px-3 text-[13px]'
const PERIODS: [number, string][] = [[1, '24h'], [7, '7d'], [30, '30d'], [90, '90d'], [180, '6m'], [0, 'Custom']]

/** One headline figure. Those with a daily series are buttons that switch the chart below. */
function Metric({ label, value, now, before, note, lowerIsBetter, on, pick }: { label: string; value: string; now: number; before: number; note?: string; lowerIsBetter?: boolean; on?: boolean; pick?: () => void }) {
  const pct = before ? Math.round(((now - before) / before) * 100) : null
  const good = pct !== null && (lowerIsBetter ? pct <= 0 : pct >= 0)
  const Tag = pick ? 'button' : 'div'
  return (
    <Tag onClick={pick} aria-pressed={pick ? on : undefined} className={cx('relative px-5 py-6 text-left sm:px-7', pick && 'hover:bg-raise/40')}>
      <p className={cx('text-[13px]', on ? 'font-semibold text-fg' : 'text-dim')}>{label}</p>
      <p className="mt-2 font-display text-[40px] leading-none font-semibold tracking-tight num">{value}</p>
      <p className="mt-3 text-xs text-dim">
        {pct === null ? (
          (note ?? 'No earlier period yet')
        ) : (
          <>
            <span className={cx('font-semibold', good ? 'text-mint' : 'text-bad')}>
              {pct >= 0 ? '+' : ''}
              {pct}%
            </span>{' '}
            on the period before
          </>
        )}
      </p>
      {on && <span className="absolute inset-x-5 -bottom-px h-0.5 rounded-full bg-acid sm:inset-x-7" />}
    </Tag>
  )
}

function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 overflow-hidden rounded-3xl border border-line bg-panel shadow-[var(--k-shadow-1)]">
      <header className="flex items-baseline justify-between gap-3 px-6 pt-5 pb-3">
        <h2 className="font-display text-[17px] font-semibold">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  )
}

function Money({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-line py-3">
      <dt className="text-[13px] text-dim">{label}</dt>
      <dd className="font-display text-[19px] font-semibold num">
        {value}
        {unit && <span className="ml-1.5 text-xs font-medium text-dim">{unit}</span>}
      </dd>
    </div>
  )
}
