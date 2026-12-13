import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, ChevronRight, RefreshCw, X } from 'lucide-react'
import { api, type Row } from '../lib/api'
import { ago, num, short } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Trend } from '../components/Chart'
import { Button, Card, ErrorBox, Sk, SkList, cx, useLoad } from '../components/ui'
import { Fields, Value } from '../components/Value'
import { PageHead } from './Shell'

const ATTENTION: Record<string, string> = {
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
  const { network } = useAdmin()
  const [days, setDays] = useState(30)
  const [kind, setKind] = useState('')
  const [open, setOpen] = useState<Row | null>(null)
  const ov = useLoad(() => api.overview(), [])
  const m = useLoad(() => api.metrics(days, kind), [days, kind])
  const h = useLoad(() => api.health(), [])
  const recent = useLoad(() => api.browse('events', { limit: 10 }), [])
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
          <option value="bridge">Cross-chain</option>
        </select>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" className={PICK}>
          <option value={1}>24 hours</option>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
          <option value={180}>180 days</option>
        </select>
        <Button onClick={() => (ov.reload(), m.reload(), h.reload(), recent.reload())}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {m.error && <ErrorBox error={m.error} onRetry={m.reload} />}

      {!d || !ov.data ? (
        <Sk className="h-44 w-full rounded-xl" />
      ) : (
        <div className="card overflow-hidden">
          <div className="grid gap-px bg-line sm:grid-cols-3 [&>*]:bg-panel">
            <Figure big label="Successful transactions" value={now.ok.toLocaleString()} now={now.ok} before={before.ok} />
            <Figure big label="Success rate" value={now.rate === null ? '—' : `${now.rate.toFixed(1)}%`} now={now.rate ?? 0} before={before.rate ?? 0} />
            <div className="p-5">
              <p className="text-[13px] text-dim">Transfer volume</p>
              {!assets.length && <p className="mt-2 font-display text-[28px] leading-none font-semibold">—</p>}
              {assets.map((a) => (
                <p key={a} className="mt-2 font-display text-[22px] leading-tight font-semibold num">
                  {num(vol('now', a), 2)} <span className="text-sm text-dim">{a}</span>
                </p>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-px border-t border-line bg-line md:grid-cols-3 xl:grid-cols-6 [&>*]:bg-panel">
            <Figure label="Wallets" value={ov.data.counts.wallets.toLocaleString()} />
            <Figure label="Active wallets" value={now.active.toLocaleString()} now={now.active} before={before.active} />
            <Figure label="Failed" value={now.failed.toLocaleString()} now={now.failed} before={before.failed} lowerIsBetter />
            <Figure label="Naira bought" value={naira(now.bought)} now={now.bought} before={before.bought} />
            <Figure label="Naira cashed out" value={naira(now.cashed)} now={now.cashed} before={before.cashed} />
            <Figure label="Fees earned" value={`${num(now.fees, 2)} USDC`} now={now.fees} before={before.fees} />
          </div>
        </div>
      )}

      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            {(['ok', 'failed'] as const).map((k) => (
              <Card key={k} title={k === 'ok' ? 'Successful, by day' : 'Failed, by day'}>
                <div className="p-4">{d ? <Trend series={series(k)} /> : <Sk className="h-[250px] w-full" />}</div>
              </Card>
            ))}
          </div>

          <Card title="Latest activity" aside={<Link to="/r/events" className="flex items-center gap-0.5 text-[12px] text-dim hover:text-fg">All transactions <ChevronRight className="size-3.5" /></Link>}>
            {recent.error ? (
              <ErrorBox error={recent.error} onRetry={recent.reload} />
            ) : !recent.data ? (
              <SkList rows={5} avatar={false} />
            ) : !recent.data.items.length ? (
              <p className="px-4 py-6 text-center text-[13px] text-dim">No transactions yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {recent.data.items.map((e) => (
                  <li key={String(e.id)}>
                    <button onClick={() => setOpen(e)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2.5 text-left text-[13px] hover:bg-raise/50 sm:grid-cols-[minmax(0,1fr)_9rem_7rem_5rem]">
                      <span className="min-w-0 truncate font-medium">{String(e.title ?? e.kind)}</span>
                      <span className="hidden font-mono text-xs text-dim sm:block">{short(String(e.address ?? ''))}</span>
                      <span className="hidden sm:block">
                        <Value k="status" v={e.status} />
                      </span>
                      <span className="text-right text-xs text-dim">{ago(e.at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="order-first space-y-4 xl:order-none">
          <Card title="Attention required" aside={waiting.length ? <Link to="/inbox" className="text-[12px] font-semibold text-acid-ink hover:underline">Open inbox</Link> : null}>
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

          <Card title="System health" aside={h.data && <span className="text-xs text-dim">Checked {ago(h.data.checkedAt)}</span>}>
            {h.error ? (
              <ErrorBox error={h.error} onRetry={h.reload} />
            ) : !h.data ? (
              <SkList rows={5} avatar={false} />
            ) : (
              <ul className="divide-y divide-line">
                {h.data.checks.map((c) => (
                  <li key={c.name} className="px-4 py-2.5 text-[13px]">
                    <div className="flex items-center justify-between gap-3">
                      <span>{c.name}</span>
                      <span className={cx('flex items-center gap-1.5 text-xs font-medium', c.state === 'down' ? 'text-bad' : c.state === 'degraded' ? 'text-warn' : 'text-mint')}>
                        <span className="size-1.5 rounded-full bg-current" />
                        {c.state[0]!.toUpperCase() + c.state.slice(1)}
                      </span>
                    </div>
                    {c.state !== 'operational' && <p className="mt-1 text-xs text-dim [overflow-wrap:anywhere]">{c.detail}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {open && <Record row={open} network={network} onClose={() => setOpen(null)} />}
    </>
  )
}

const PICK = 'h-9 rounded-lg border border-line-strong bg-panel px-2.5 text-[13px]'

function Figure({ label, value, now, before, big, lowerIsBetter }: { label: string; value: string; now?: number; before?: number; big?: boolean; lowerIsBetter?: boolean }) {
  const pct = now !== undefined && before ? Math.round(((now - before) / before) * 100) : null
  const good = pct !== null && (lowerIsBetter ? pct <= 0 : pct >= 0)
  return (
    <div className={big ? 'p-5' : 'p-4'}>
      <p className="text-[13px] text-dim">{label}</p>
      <p className={cx('mt-2 font-display leading-none font-semibold tracking-tight num', big ? 'text-[28px]' : 'text-lg')}>{value}</p>
      {pct !== null && (
        <p className={cx('mt-2 flex items-center text-xs font-medium num', good ? 'text-mint' : 'text-bad')}>
          {pct >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
          {Math.abs(pct)}% <span className="ml-1 font-normal text-dim">vs previous</span>
        </p>
      )}
    </div>
  )
}

/** One transaction in full, in a panel from the right. */
function Record({ row, network, onClose }: { row: Row; network: string | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label="Transaction details" className="m-0 ml-auto h-dvh max-h-dvh w-[min(30rem,100vw)] border-l border-line bg-panel text-fg backdrop:bg-black/40">
      <div className="sticky top-0 flex items-center justify-between border-b border-line bg-panel px-5 py-3">
        <h2 className="font-display text-base font-semibold">Transaction</h2>
        <button onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-md text-dim hover:bg-raise">
          <X className="size-4" />
        </button>
      </div>
      <Fields row={row} network={network} />
      <div className="p-5">
        <Link to={`/users/${String(row.address)}`} className="text-[13px] font-semibold text-acid-ink hover:underline">
          Open this wallet
        </Link>
      </div>
    </dialog>
  )
}
