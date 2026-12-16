import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ChevronLeft, ChevronRight, FileDown, FileSpreadsheet } from 'lucide-react'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { Button, PageHead, Panel, SkeletonLines, cx } from '../../components/ui'
import { KlyroEmpty } from '../../components/KlyroEmpty'
import { Mark } from '../../components/Logo'
import { haptic } from '../../components/Pro'
import { useHistory, type Row } from './StellarActivity'
import { useStore } from '../../lib/store'
import { short } from '../../lib/stellar'
import { useMyUsername } from '../../components/Username'

const ASSETS = ['USDC', 'XLM'] as const
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const monthStart = (key: string) => {
  const [y, m] = key.split('-').map(Number)
  return new Date(y, m - 1, 1).getTime()
}
const monthEnd = (key: string) => {
  const [y, m] = key.split('-').map(Number)
  return new Date(y, m, 1).getTime()
}
const shift = (key: string, by: number) => {
  const [y, m] = key.split('-').map(Number)
  return monthKey(new Date(y, m - 1 + by, 1))
}
const label = (key: string) => new Date(monthStart(key)).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
const fmt = (n: number, a: string) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: a === 'XLM' ? 4 : 2 })
const signed = (r: Row) => (r.dir === 'in' ? 1 : -1) * (Number(r.amount) || 0)

/** A month of money in and out, with balances, to download as PDF or CSV. */
export default function Statement() {
  return (
    <>
      <PageHead title="Statement">A month of payments with opening and closing balances. Save it as a PDF for a landlord, a visa application or your books, or as CSV for a spreadsheet.</PageHead>
      <StellarGate>
        <StatementInner />
      </StellarGate>
    </>
  )
}

function StatementInner() {
  const [params, setParams] = useSearchParams()
  const now = monthKey(new Date())
  const m = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') && params.get('month')! <= now ? params.get('month')! : now
  const setMonth = (k: string) => (haptic(), setParams({ month: k }, { replace: true }))
  const { rows, tl } = useHistory()
  const { address, state } = useStellarState()
  const account = useStore((s) => s.account)
  const [me] = useMyUsername()

  const start = monthStart(m)
  const end = monthEnd(m)
  const counted = (r: Row) => r.status !== 'failed' && !!r.amount && !!r.asset
  const inMonth = useMemo(() => rows.filter((r) => r.at >= start && r.at < end).sort((a, b) => a.at - b.at), [rows, start, end])

  // Balances are worked back from today's: only reliable if the history reaches the month's start.
  const covered = !!tl.data && (tl.data.items.length < 100 || rows.some((r) => r.at < start))
  const balances = useMemo(() => {
    if (!state) return null
    return ASSETS.map((a) => {
      const current = Number(state.balances[a] ?? 0)
      const after = rows.filter((r) => counted(r) && r.asset === a && r.at >= end).reduce((s, r) => s + signed(r), 0)
      const during = inMonth.filter((r) => counted(r) && r.asset === a)
      const moneyIn = during.filter((r) => r.dir === 'in').reduce((s, r) => s + Number(r.amount), 0)
      const moneyOut = during.filter((r) => r.dir === 'out').reduce((s, r) => s + Number(r.amount), 0)
      const closing = current - after
      return { asset: a, opening: closing - moneyIn + moneyOut, moneyIn, moneyOut, closing }
    }).filter((b) => b.opening || b.closing || b.moneyIn || b.moneyOut || b.asset === 'USDC')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, rows, inMonth, end])

  const holder = account?.passkey.label ?? 'Klyro wallet'
  const csv = () => {
    const cell = (v: string | number | null | undefined) => {
      const s = v === undefined || v === null ? '' : String(v)
      return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
    }
    const lines: (string | number | null | undefined)[][] = [[`Klyro statement for ${label(m)}`], ['Account', holder], ['Wallet', address], []]
    if (balances && covered) {
      lines.push(['Asset', 'Opening balance', 'Money in', 'Money out', 'Closing balance'])
      for (const b of balances) lines.push([b.asset, fmt(b.opening, b.asset), fmt(b.moneyIn, b.asset), fmt(b.moneyOut, b.asset), fmt(b.closing, b.asset)])
      lines.push([])
    }
    lines.push(['Date', 'Time (UTC)', 'Description', 'Counterparty', 'Money in', 'Money out', 'Asset', 'Status', 'Transaction'])
    for (const r of inMonth) {
      const d = new Date(r.at).toISOString()
      lines.push([d.slice(0, 10), d.slice(11, 19), r.title, r.party, r.dir === 'in' ? r.amount : '', r.dir === 'out' ? r.amount : '', r.asset, r.status, r.tx])
    }
    const blob = new Blob([lines.map((l) => l.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `klyro-statement-${m}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const pdf = () => {
    document.body.classList.add('printing-doc')
    const done = () => (document.body.classList.remove('printing-doc'), window.removeEventListener('afterprint', done))
    window.addEventListener('afterprint', done)
    window.print()
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-full border border-line bg-panel p-1">
          <button onClick={() => setMonth(shift(m, -1))} aria-label="Previous month" className="grid size-9 place-items-center rounded-full hover:bg-raise">
            <ChevronLeft className="size-4" />
          </button>
          <input type="month" value={m} max={now} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-9 w-40 bg-transparent text-center text-sm font-medium focus:outline-none" aria-label="Month" />
          <button onClick={() => setMonth(shift(m, 1))} disabled={m >= now} aria-label="Next month" className="grid size-9 place-items-center rounded-full hover:bg-raise disabled:opacity-30">
            <ChevronRight className="size-4" />
          </button>
        </div>
        <div className="flex gap-2">
          <Button onClick={csv} disabled={!tl.data}>
            <FileSpreadsheet className="size-4" /> CSV
          </Button>
          <Button variant="primary" onClick={pdf} disabled={!tl.data}>
            <FileDown className="size-4" /> Save as PDF
          </Button>
        </div>
      </div>

      <Panel className="print-doc">
        <div className="p-6 sm:p-10">
          <header className="flex flex-wrap items-start justify-between gap-6 border-b border-line pb-6">
            <div className="flex items-center gap-3">
              <Mark className="size-10" blink={false} />
              <div>
                <p className="font-display text-xl font-semibold">Account statement</p>
                <p className="text-sm text-dim">{label(m)}</p>
              </div>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-dim">Account holder</dt>
              <dd className="font-medium">{holder}</dd>
              {me?.name && (
                <>
                  <dt className="text-dim">Username</dt>
                  <dd>@{me.name}</dd>
                </>
              )}
              <dt className="text-dim">Wallet</dt>
              <dd className="font-mono text-xs leading-5">{address ? short(address) : '—'}</dd>
              <dt className="text-dim">Generated</dt>
              <dd>{new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })}</dd>
            </dl>
          </header>

          {!tl.data ? (
            <SkeletonLines lines={6} className="py-6" />
          ) : (
            <>
              <section className="grid gap-3 py-6 sm:grid-cols-2 lg:grid-cols-4">
                {balances && covered ? (
                  balances.map((b) => (
                    <div key={b.asset} className="col-span-full grid grid-cols-2 gap-3 rounded-2xl border border-line p-4 sm:grid-cols-4">
                      <Fig k={`Opening, ${b.asset}`} v={fmt(b.opening, b.asset)} />
                      <Fig k="Money in" v={`${b.moneyIn > 0 ? '+' : ''}${fmt(b.moneyIn, b.asset)}`} tone="in" />
                      <Fig k="Money out" v={`${b.moneyOut > 0 ? '−' : ''}${fmt(b.moneyOut, b.asset)}`} />
                      <Fig k={`Closing, ${b.asset}`} v={fmt(b.closing, b.asset)} strong />
                    </div>
                  ))
                ) : (
                  <p className="col-span-full rounded-2xl bg-raise px-4 py-3 text-sm text-dim">Balances for this month aren't available: it's older than the history Klyro keeps for your wallet. The payments below are complete.</p>
                )}
              </section>

              {inMonth.length === 0 ? (
                <KlyroEmpty title={`No payments in ${label(m)}`}>Pick another month above.</KlyroEmpty>
              ) : (
                <div className="-mx-2">
                  <table className="stack-table w-full text-sm sm:min-w-[640px]">
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-dim">
                        <th className="px-2 py-2 font-medium">Date</th>
                        <th className="px-2 py-2 font-medium">Description</th>
                        <th className="px-2 py-2 font-medium">Counterparty</th>
                        <th className="px-2 py-2 text-right font-medium">Money in</th>
                        <th className="px-2 py-2 text-right font-medium">Money out</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {inMonth.map((r) => (
                        <tr key={r.id} className={cx(r.status === 'failed' && 'text-faint line-through')}>
                          <td data-label="Date" className="px-2 py-2.5 whitespace-nowrap tabular-nums">{new Date(r.at).toLocaleDateString(undefined, { day: '2-digit', month: 'short' })}</td>
                          <td data-label="Description" className="px-2 py-2.5">
                            {r.title}
                            {r.status !== 'confirmed' && <span className="ml-1.5 text-xs text-dim">({r.status})</span>}
                          </td>
                          <td data-label="Counterparty" className="px-2 py-2.5 font-mono text-xs text-dim">{r.party ? short(r.party) : '—'}</td>
                          <td data-label="Money in" className="px-2 py-2.5 text-right whitespace-nowrap tabular-nums text-mint">{r.dir === 'in' && r.amount ? `+${r.amount} ${r.asset}` : ''}</td>
                          <td data-label="Money out" className="px-2 py-2.5 text-right whitespace-nowrap tabular-nums">{r.dir === 'out' ? (r.amount ? `−${r.amount} ${r.asset}` : r.ngn ? `₦${r.ngn.toLocaleString()}` : '') : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="mt-8 border-t border-line pt-4 text-xs text-dim">
                Klyro wallets hold USDC and XLM on the Stellar network. Every payment above can be checked on a public Stellar explorer by its transaction. Times are in your local time zone; the CSV uses UTC.
              </p>
            </>
          )}
        </div>
      </Panel>
    </div>
  )
}

function Fig({ k, v, tone, strong }: { k: string; v: string; tone?: 'in'; strong?: boolean }) {
  return (
    <div>
      <p className="text-xs text-dim">{k}</p>
      <p className={cx('mt-0.5 tabular-nums', strong ? 'font-display text-lg font-semibold' : 'font-medium', tone === 'in' && 'text-mint')}>{v}</p>
    </div>
  )
}
