import { useState } from 'react'
import { CHAINS, chainName } from '../lib/format'
import { TONE, assetTone, type ToneName } from '../lib/colors'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, ChevronRight, Percent, RefreshCw, Users, XCircle } from 'lucide-react'
import { api } from '../lib/api'
import { ago, num } from '../lib/format'
import { Trend } from '../components/Chart'
import { Button, Card, ErrorBox, Sk, SkList, cx, useLoad } from '../components/ui'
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
  const [line, setLine] = useState<'ok' | 'failed'>('ok')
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
  const series = (k: 'ok' | 'failed') => (d?.series ?? []).map((x) => ({ day: x.day, n: x[k] }))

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
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" className={PICK}>
          <option value={1}>24 hours</option>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
          <option value={180}>180 days</option>
          <option value={0}>Custom</option>
        </select>
        {custom && (
          <>
            <input type="date" aria-label="From" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} className={PICK} />
            <input type="date" aria-label="To" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} className={PICK} />
          </>
        )}
        <Button onClick={() => (ov.reload(), m.reload(), h.reload(), recent.reload())}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {m.error && <ErrorBox error={m.error} onRetry={m.reload} />}

      {!d || !ov.data ? (
        <Sk className="h-56 w-full rounded-xl" />
      ) : (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <Hero tone="green" icon={CheckCircle2} label="Successful transactions" value={now.ok.toLocaleString()} now={now.ok} before={before.ok} />
          <Hero tone="blue" icon={Percent} label="Success rate" value={now.rate === null ? '—' : `${now.rate.toFixed(1)}%`} now={now.rate ?? 0} before={before.rate ?? 0} />
          <Hero tone="violet" icon={Users} label="Active wallets" value={now.active.toLocaleString()} now={now.active} before={before.active} note={`of ${ov.data.counts.wallets.toLocaleString()} wallets`} />
          <Hero tone="red" icon={XCircle} label="Failed" value={now.failed.toLocaleString()} now={now.failed} before={before.failed} lowerIsBetter />
        </div>
      )}

      {!!waiting.length && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-amber/30 bg-amber/10 px-4 py-3">
          <AlertTriangle className="size-4 text-amber" />
          <span className="text-[13px] font-semibold">Needs attention</span>
          {waiting.map(([k, n]) => (
            <Link key={k} to={`/inbox?q=${k}`} className="rounded-full border border-line-strong bg-panel px-3 py-1 text-[13px] hover:border-amber">
              {ATTENTION[k] ?? k} <b className="num">{n}</b>
            </Link>
          ))}
        </div>
      )}

      <div className="mt-3 grid items-stretch gap-3 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card
          title="Transactions by day"
          aside={
            <span className="flex gap-1">
              {(['ok', 'failed'] as const).map((k) => (
                <button key={k} aria-pressed={line === k} onClick={() => setLine(k)} className={cx('rounded-full px-3 py-0.5 text-xs font-semibold', line !== k ? 'text-dim hover:text-fg' : k === 'ok' ? 'bg-mint/15 text-mint' : 'bg-bad/15 text-bad')}>
                  {k === 'ok' ? 'Successful' : 'Failed'}
                </button>
              ))}
            </span>
          }
        >
          <div className="p-4">{d ? <Trend tone={line === 'ok' ? 'text-mint' : 'text-bad'} series={series(line)} previous={d.series.map((x) => (line === 'ok' ? x.ok_before : x.failed_before))} /> : <Sk className="h-[250px] w-full" />}</div>
        </Card>
        <Card title="Money moved">
          {!d ? (
            <SkList rows={5} avatar={false} />
          ) : (
            <ul className="divide-y divide-line text-[13px]">
              {assets.map((a) => (
                <Money key={a} tone={assetTone(a)} label={`${a} sent`} value={`${num(vol('now', a), 2)} ${a}`} />
              ))}
              <Money tone={TONE.amber} label="Naira bought" value={naira(now.bought)} />
              <Money tone={TONE.pink} label="Naira cashed out" value={naira(now.cashed)} />
              <Money tone={TONE.orange} label="Fees earned" value={`${num(now.fees, 2)} USDC`} />
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-3">
        <Card title="System health" aside={h.data && <span className="text-xs text-dim">Checked {ago(h.data.checkedAt)}</span>}>
          {h.error ? (
            <ErrorBox error={h.error} onRetry={h.reload} />
          ) : !h.data ? (
            <Sk className="m-4 h-10" />
          ) : (
            <ul className="flex flex-wrap gap-2 p-4">
              {h.data.checks.map((c) => (
                <li key={c.name} title={c.detail} className={cx('rounded-lg border px-3 py-1.5 text-[13px]', TONE[c.state === 'down' ? 'red' : c.state === 'degraded' ? 'amber' : 'green'])}>
                  <b>{c.name}</b> {c.state}
                  {c.state !== 'operational' && <span className="block max-w-xs truncate text-xs">{c.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-3">
        <Card title="Latest activity" aside={<Link to="/transactions" className="flex items-center gap-0.5 text-[12px] text-dim hover:text-fg">All transactions <ChevronRight className="size-3.5" /></Link>}>
          {recent.error ? <ErrorBox error={recent.error} onRetry={recent.reload} /> : !recent.data ? <SkList rows={5} avatar={false} /> : <TxList items={recent.data.items} changed={recent.reload} />}
        </Card>
      </div>
    </>
  )
}

const PICK = 'h-9 rounded-lg border border-line-strong bg-panel px-2.5 text-[13px]'

function Hero({ tone, icon: Icon, label, value, now, before, note, lowerIsBetter }: { tone: ToneName; icon: typeof Users; label: string; value: string; now: number; before: number; note?: string; lowerIsBetter?: boolean }) {
  const pct = before ? Math.round(((now - before) / before) * 100) : null
  const good = pct !== null && (lowerIsBetter ? pct <= 0 : pct >= 0)
  return (
    <div className={cx('rounded-2xl border p-4 sm:p-5', TONE[tone])}>
      <p className="flex items-center gap-2 text-[13px] font-semibold">
        <Icon className="size-4" /> {label}
      </p>
      <p className="mt-3 font-display text-[32px] leading-none font-semibold tracking-tight text-fg num">{value}</p>
      <p className="mt-2 text-xs text-dim">
        {pct !== null ? (
          <span className={cx('font-semibold', good ? 'text-mint' : 'text-bad')}>
            {pct >= 0 ? 'Up' : 'Down'} {Math.abs(pct)}%
          </span>
        ) : (
          (note ?? 'Nothing earlier to compare')
        )}
        {pct !== null && ' on the period before'}
      </p>
    </div>
  )
}

function Money({ tone, label, value }: { tone: string; label: string; value: string }) {
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3">
      <span className={cx('rounded-md border px-2 py-0.5 text-xs font-semibold', tone)}>{label}</span>
      <span className="font-display text-base font-semibold num">{value}</span>
    </li>
  )
}
