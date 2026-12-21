/**
 * Where your money went: a month by category (your tags, else the kind of payment), the biggest payments,
 * a note when this week runs above usual, totals per person for the year, today's money in and out, and a
 * printable monthly report. Read from the same history as the History page; nothing new is stored.
 */
import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Printer, TrendingUp } from 'lucide-react'
import { StellarGate } from '../../components/StellarGate'
import { Button, PageHead, Panel, SkeletonLines, cx } from '../../components/ui'
import { useHistory, useNgnPrices, type Row } from './StellarActivity'
import { usePaymentNotes } from '../../lib/paymentNotes'
import { fmtNgn } from '../../lib/worth'

const DAY = 86_400_000
const KIND: Record<string, string> = { bill: 'Bills', cashout: 'Cash out', bridge: 'Other chains', transfer: 'People', payment: 'People' }
const counts = (r: Row) => r.status !== 'failed' && r.kind !== 'swap' && r.refund !== 'sent'

export default function Spending() {
  return (
    <>
      <PageHead title="Spending">Where your money went: by category, the biggest payments, who you pay most, and today. Tag a payment in History to give it your own category.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const history = useHistory()
  const price = useNgnPrices()
  const notes = usePaymentNotes()
  const [offset, setOffset] = useState(0)
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth() - offset, 1).getTime()
  const end = new Date(now.getFullYear(), now.getMonth() - offset + 1, 1).getTime()
  const monthName = new Date(start).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  const ngnOf = (r: Row) => r.ngn ?? (r.amount && price(r.asset) ? Number(r.amount) * price(r.asset)! : 0)
  const rows = useMemo(() => history.rows.filter(counts), [history.rows])

  const month = rows.filter((r) => r.at >= start && r.at < end)
  const out = month.filter((r) => r.dir === 'out')
  const inn = month.filter((r) => r.dir === 'in')
  const outTotal = out.reduce((a, r) => a + ngnOf(r), 0)
  const inTotal = inn.reduce((a, r) => a + ngnOf(r), 0)
  const cats = new Map<string, number>()
  for (const r of out) {
    const c = notes[r.id]?.tag || KIND[r.kind] || 'Other'
    cats.set(c, (cats.get(c) ?? 0) + ngnOf(r))
  }
  const catList = [...cats.entries()].sort((a, b) => b[1] - a[1])
  const biggest = [...out].sort((a, b) => ngnOf(b) - ngnOf(a)).slice(0, 5)

  // This week against the four before it.
  const wk = (n: number) => rows.filter((r) => r.dir === 'out' && r.at >= Date.now() - (n + 1) * 7 * DAY && r.at < Date.now() - n * 7 * DAY).reduce((a, r) => a + ngnOf(r), 0)
  const thisWeek = wk(0)
  const usual = [1, 2, 3, 4].map(wk).reduce((a, b) => a + b, 0) / 4

  // People: this year, by the other party.
  const yearStart = new Date(now.getFullYear(), 0, 1).getTime()
  const people = new Map<string, { name: string; out: number; in: number; n: number }>()
  for (const r of rows) {
    if (r.at < yearStart || !r.party || r.naira || r.kind !== 'transfer') continue
    const p = people.get(r.party) ?? { name: r.name, out: 0, in: 0, n: 0 }
    p[r.dir] += ngnOf(r)
    p.n++
    people.set(r.party, p)
  }
  const peopleList = [...people.entries()].map(([party, v]) => ({ party, ...v })).sort((a, b) => b.out + b.in - (a.out + a.in)).slice(0, 8)

  // Today.
  const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const today = rows.filter((r) => r.at >= today0)
  const tIn = today.filter((r) => r.dir === 'in')
  const tOut = today.filter((r) => r.dir === 'out')

  const print = () => {
    document.body.classList.add('printing-doc')
    const done = () => (document.body.classList.remove('printing-doc'), window.removeEventListener('afterprint', done))
    window.addEventListener('afterprint', done)
    window.print()
  }

  if (!history.tl.data) return <SkeletonLines lines={8} className="card p-5" />
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      {usual > 0 && thisWeek > usual * 1.25 && (
        <div className="flex items-start gap-3 rounded-2xl bg-warn/10 px-4 py-3 text-sm text-warn lg:col-span-3">
          <TrendingUp className="mt-0.5 size-4 shrink-0" />
          <span>
            You've spent {fmtNgn(thisWeek)} in the last 7 days, {Math.round((thisWeek / usual - 1) * 100)}% more than your usual week ({fmtNgn(usual)}).
          </span>
        </div>
      )}

      <Panel className="print-doc lg:col-span-2" label="Month report">
        <div className="p-5">
          <div className="no-print flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1">
              <button onClick={() => setOffset(offset + 1)} disabled={offset >= 11} className="grid size-8 place-items-center rounded-full text-dim hover:bg-raise disabled:opacity-30" aria-label="Previous month">
                <ChevronLeft className="size-4" />
              </button>
              <span className="min-w-36 text-center text-sm font-medium">{monthName}</span>
              <button onClick={() => setOffset(offset - 1)} disabled={offset === 0} className="grid size-8 place-items-center rounded-full text-dim hover:bg-raise disabled:opacity-30" aria-label="Next month">
                <ChevronRight className="size-4" />
              </button>
            </span>
            <Button onClick={print} className="h-9">
              <Printer className="size-4" /> Print or save as PDF
            </Button>
          </div>
          <h2 className="mt-4 hidden font-display text-xl font-semibold print:block">Klyro spending report, {monthName}</h2>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-raise/60 px-4 py-3">
              <p className="text-xs text-dim">Money in</p>
              <p className="font-display text-xl font-semibold text-mint tabular-nums">{fmtNgn(inTotal)}</p>
              <p className="text-xs text-dim">{inn.length} payments</p>
            </div>
            <div className="rounded-2xl bg-raise/60 px-4 py-3">
              <p className="text-xs text-dim">Money out</p>
              <p className="font-display text-xl font-semibold tabular-nums">{fmtNgn(outTotal)}</p>
              <p className="text-xs text-dim">{out.length} payments</p>
            </div>
          </div>
          <h3 className="micro mt-6 text-dim">By category</h3>
          {catList.length ? (
            <ul className="mt-2 space-y-2">
              {catList.map(([c, v]) => (
                <li key={c} className="text-sm">
                  <div className="flex justify-between gap-3">
                    <span>{c}</span>
                    <span className="font-medium tabular-nums">
                      {fmtNgn(v)} <span className="text-xs text-dim">({outTotal ? Math.round((v / outTotal) * 100) : 0}%)</span>
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-raise">
                    <span className="block h-full rounded-full bg-acid" style={{ width: `${outTotal ? (v / outTotal) * 100 : 0}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-dim">Nothing went out in {monthName}.</p>
          )}
          <h3 className="micro mt-6 text-dim">Biggest payments</h3>
          <ul className="mt-2 divide-y divide-line text-sm">
            {biggest.map((r) => (
              <li key={r.id} className="flex justify-between gap-3 py-2">
                <span className="min-w-0 truncate">
                  {r.name} <span className="text-xs text-dim">{new Date(r.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                </span>
                <span className="shrink-0 font-medium tabular-nums">{fmtNgn(ngnOf(r))}</span>
              </li>
            ))}
            {!biggest.length && <li className="py-2 text-dim">No payments this month yet.</li>}
          </ul>
          <p className="mt-4 text-xs text-dim">Naira at today's rates. Swaps and failed payments are left out. Tag a payment in History to put it in your own category.</p>
        </div>
      </Panel>

      <Panel label="Today">
        <div className="p-5 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-xs text-dim">In</p>
              <p className="font-display text-lg font-semibold text-mint tabular-nums">{fmtNgn(tIn.reduce((a, r) => a + ngnOf(r), 0))}</p>
              <p className="text-xs text-dim">{tIn.length} payments</p>
            </div>
            <div>
              <p className="text-xs text-dim">Out</p>
              <p className="font-display text-lg font-semibold tabular-nums">{fmtNgn(tOut.reduce((a, r) => a + ngnOf(r), 0))}</p>
              <p className="text-xs text-dim">{tOut.length} payments</p>
            </div>
          </div>
          <ul className="mt-4 divide-y divide-line">
            {today.slice(0, 8).map((r) => (
              <li key={r.id} className="flex justify-between gap-3 py-2">
                <span className="min-w-0 truncate">
                  {r.name} <span className="text-xs text-dim">{new Date(r.at).toLocaleTimeString(undefined, { timeStyle: 'short' })}</span>
                </span>
                <span className={cx('shrink-0 tabular-nums', r.dir === 'in' && 'text-mint')}>
                  {r.dir === 'in' ? '+' : '−'}
                  {fmtNgn(ngnOf(r))}
                </span>
              </li>
            ))}
            {!today.length && <li className="py-2 text-dim">No payments yet today. Anything you send shows here as it happens.</li>}
          </ul>
        </div>
      </Panel>

      <Panel className="lg:col-span-3" label={`People, ${now.getFullYear()}`}>
        {peopleList.length ? (
          <ul className="divide-y divide-line text-sm">
            {peopleList.map((p) => (
              <li key={p.party} className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
                <span className="min-w-0 truncate font-medium">{p.name}</span>
                <span className="flex gap-4 tabular-nums">
                  <span className="text-dim">Sent {fmtNgn(p.out)}</span>
                  <span className="text-mint">Got {fmtNgn(p.in)}</span>
                  <span className="text-xs text-dim">{p.n} payments</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-5 text-sm text-dim">Payments to and from people this year show here.</p>
        )}
      </Panel>
    </div>
  )
}
