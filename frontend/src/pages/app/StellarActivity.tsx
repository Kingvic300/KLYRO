import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Banknote, Download, History, Receipt, ReceiptText, Repeat } from 'lucide-react'
import { SignInPrompt, usePrivate } from '../../components/StellarGate'
import { Button, SkeletonLines, cx } from '../../components/ui'
import { Amount, Avatar, EmptyArt, PullToRefresh, haptic } from '../../components/Pro'
import { useWorth } from '../../lib/worth'
import { nameFor, payLink } from '../../lib/payees'
import { short, stellar, type StellarAction, type TimelineItem } from '../../lib/stellar'
import { useStore } from '../../lib/store'
import { useRecentSends } from '../../lib/recentSends'
import { txTransitionName } from '../../lib/viewTransition'
import { StellarGate } from '../../components/StellarGate'

/** A payment you sent, read back as the transfer that was signed. */
function paidTransfer(e: TimelineItem) {
  const a = (e.detail as { action?: StellarAction } | null)?.action
  return e.kind === 'transfer' && a?.type === 'transfer' && (a.asset === 'USDC' || a.asset === 'XLM') ? a : null
}

/** Timeline kinds that move money out of the wallet. */
const OUT_KINDS = new Set(['transfer', 'bill', 'cashout', 'bridge'])

export interface Row {
  id: string
  dir: 'in' | 'out'
  title: string
  /** Who or what, for the avatar and the row's main line. */
  name: string
  kind: string
  at: number
  status: string
  tx: string | null
  again?: string
  /** For the download: amount, asset and the other party, when known. */
  amount?: string
  asset?: string
  party?: string
  /** Naira, when the event says it (bills, cash-outs). */
  ngn?: number
}

const csvCell = (v: string | number | undefined | null) => {
  const s = v === undefined || v === null ? '' : String(v)
  // Quote everything; neutralise cells a spreadsheet would run as a formula.
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
}

/** Saves the rows as a CSV file (opens in Excel, Google Sheets or Numbers). */
function downloadCsv(rows: Row[], filter: Filter) {
  const head = ['Date', 'Time', 'Direction', 'Description', 'Amount', 'Asset', 'Counterparty', 'Status', 'Transaction']
  const lines = rows.map((r) => {
    const d = new Date(r.at)
    return [d.toISOString().slice(0, 10), d.toISOString().slice(11, 19) + ' UTC', r.dir === 'in' ? 'In' : 'Out', r.title, r.dir === 'out' && r.amount ? `-${r.amount}` : r.amount, r.asset, r.party, r.status, r.tx].map(csvCell).join(',')
  })
  const blob = new Blob([[head.map(csvCell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `klyro-history-${filter === 'all' ? '' : `${filter}-`}${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

type Filter = 'all' | 'in' | 'out'

/** "History" beside the balance on Home: opens the history page. */
export function HistoryButton({ className, filter }: { className?: string; filter?: Filter }) {
  return (
    <Link to={`/app/history${filter && filter !== 'all' ? `?filter=${filter}` : ''}`} className={cx('flex h-9 items-center gap-1.5 rounded-full border border-line px-3.5 text-sm font-medium transition-colors hover:border-line-strong hover:bg-raise', className)}>
      <History className="size-4" /> History
    </Link>
  )
}

/** Naira per unit of each token (null until prices load). */
function useNgnPrices() {
  const w = useWorth({ USDC: 1, XLM: 1 })
  return (asset?: string) => {
    const r = w.rows.find((x) => x.symbol === asset)
    return r?.price && w.rate ? r.price * w.rate : null
  }
}

/** Every payment in and out, newest first: the account's timeline plus transfers read from the chain. */
export function useHistory() {
  const address = useStore((s) => s.stellar?.address)
  const contacts = useStore((s) => s.contacts)
  const tl = usePrivate((a) => stellar.timeline(a))
  const recent = useRecentSends()
  // Payments straight to the wallet (not through the deposit address) are read from the chain.
  const [incoming, setIncoming] = useState<{ asset: string; from: string; amount: string; at: string; tx: string }[] | null>(null)
  useEffect(() => {
    if (!address) return
    let live = true
    stellar.incoming(address).then((r) => live && setIncoming(r.items), () => live && setIncoming([]))
    return () => {
      live = false
    }
  }, [address])

  const rows = useMemo(() => {
    const who = (a: string) => nameFor(a, { contacts, stellarContacts: [] }) ?? short(a)
    const out: Row[] = []
    const seen = new Set<string>()
    for (const e of tl.data?.items ?? []) {
      const t = paidTransfer(e)
      if (e.kind === 'deposit') {
        const m = /([\d.]+)\s+(USDC|XLM)/.exec(e.title)
        const from = (e.detail as { from?: string } | null)?.from
        out.push({ id: e.id, dir: 'in', kind: 'deposit', name: from ? who(from) : 'Deposit', title: e.title, at: Date.parse(e.at), status: e.status, tx: e.tx, amount: m?.[1], asset: m?.[2], party: from })
        if (e.tx) seen.add(e.tx)
      } else if (OUT_KINDS.has(e.kind)) {
        const naira = /₦\s?([\d,]+(?:\.\d+)?)/.exec(e.title)
        const name = t ? who(t.to) : e.kind === 'bill' ? e.title.split(/ delivered| failed|:/)[0] : e.kind === 'cashout' ? 'Cash out to bank' : e.kind === 'bridge' ? 'Sent to another chain' : e.title
        out.push({ id: e.id, dir: 'out', kind: e.kind, name, title: e.title, at: Date.parse(e.at), status: e.status, tx: e.tx, again: t && e.status === 'confirmed' ? payLink({ to: t.to, amount: t.amount, unit: t.asset as 'USDC' | 'XLM' }) : undefined, amount: t?.amount, asset: t?.asset, party: t?.to, ngn: !t && naira ? Number(naira[1].replace(/,/g, '')) : undefined })
        if (e.tx) seen.add(e.tx)
      }
    }
    for (const i of incoming ?? []) {
      if (seen.has(i.tx)) continue
      seen.add(i.tx)
      const amount = i.amount.replace(/\.?0+$/, '')
      out.push({ id: `in-${i.tx}-${i.from}`, dir: 'in', kind: 'transfer', name: who(i.from), title: `${amount} ${i.asset} from ${who(i.from)}`, at: Date.parse(i.at), status: 'confirmed', tx: i.tx, amount, asset: i.asset, party: i.from })
    }
    // Just sent from this tab: show it now, until the timeline lists it.
    for (const r of recent) {
      if (seen.has(r.hash)) continue
      const name = who(r.to)
      out.push({ id: `sent-${r.hash}`, dir: 'out', kind: 'transfer', name, title: `${r.amount} ${r.asset} to ${name}`, at: r.at, status: 'confirmed', tx: r.hash, again: payLink({ to: r.to, amount: r.amount, unit: r.asset }), amount: r.amount, asset: r.asset, party: r.to })
    }
    return out.sort((a, b) => b.at - a.at)
  }, [tl.data, incoming, contacts, recent])
  return { rows, tl }
}

const dayLabel = (t: number) => {
  const d = new Date(t)
  const today = new Date()
  const y = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  if (today.getTime() - t < 6 * 86_400_000) return d.toLocaleDateString(undefined, { weekday: 'long' })
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

/** Payment rows grouped by day: a face, who, when, and the amount in naira. */
export function HistoryRows({ rows, actions = true }: { rows: Row[]; actions?: boolean }) {
  const price = useNgnPrices()
  return (
    <ul>
      {rows.map((r, i) => {
        const day = dayLabel(r.at)
        const head = i === 0 || dayLabel(rows[i - 1].at) !== day
        const per = price(r.asset)
        const ngn = r.ngn ?? (r.amount && per ? Number(r.amount) * per : null)
        const sub = r.amount && r.asset ? `${r.dir === 'out' ? '−' : '+'}${r.amount} ${r.asset}` : undefined
        const icon = r.kind === 'bill' ? <Receipt className="size-4" /> : r.kind === 'cashout' ? <Banknote className="size-4" /> : null
        return (
          <li key={r.id}>
            {head && <p className="px-1 pt-4 pb-1.5 text-xs font-medium text-faint first:pt-1">{day}</p>}
            <div className="group flex items-center gap-3 rounded-2xl px-1 py-2 transition-colors">
              <RowMain r={r} icon={icon} link={actions && !!r.tx && r.status === 'confirmed'} />
              {actions && r.again && (
                <Link to={r.again} className="hidden shrink-0 items-center gap-1 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:bg-raise sm:flex" aria-label={`Pay ${r.name} again`}>
                  <Repeat className="size-3.5" /> Again
                </Link>
              )}
              {ngn !== null || sub ? <Amount ngn={ngn} sub={ngn !== null ? sub : undefined} dir={r.dir} size="sm" /> : <span className="max-w-[40%] truncate text-right text-xs text-dim">{r.title}</span>}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** Face, who and when. With a receipt, the whole block opens it with a view transition. */
function RowMain({ r, icon, link }: { r: Row; icon: ReactNode; link: boolean }) {
  const body = (
    <>
      <span className="relative" style={link && r.tx ? { viewTransitionName: txTransitionName(r.tx) } : undefined}>
        {icon ? <span className="grid size-10 place-items-center rounded-full bg-raise text-dim">{icon}</span> : <Avatar seed={r.party ?? r.name} name={r.name} />}
        <span className={cx('absolute -right-0.5 -bottom-0.5 grid size-4.5 place-items-center rounded-full border-2 border-[var(--k-panel)]', r.status === 'failed' ? 'bg-bad text-white' : r.dir === 'in' ? 'bg-mint text-white' : 'bg-fg text-ink')}>
          {r.dir === 'in' ? <ArrowDownLeft className="size-2.5" strokeWidth={3} /> : <ArrowUpRight className="size-2.5" strokeWidth={3} />}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className={cx('block truncate text-sm font-medium', r.status === 'failed' && 'text-bad')}>{r.name}</span>
        <span className="block truncate text-xs text-dim">
          {new Date(r.at).toLocaleTimeString(undefined, { timeStyle: 'short' })} · {r.dir === 'in' ? 'Received' : r.kind === 'bill' ? 'Bill' : r.kind === 'cashout' ? 'Cash out' : 'Sent'}
          {r.status === 'failed' ? ' · failed' : r.status === 'pending' ? ' · pending' : ''}
          {link && (
            <span className="ml-1.5 inline-flex items-center gap-0.5 text-fg group-hover/main:underline">
              · <ReceiptText className="size-3" /> Receipt
            </span>
          )}
        </span>
      </span>
    </>
  )
  if (!link || !r.tx) return <span className="flex min-w-0 flex-1 items-center gap-3">{body}</span>
  return (
    <Link to={`/receipt/${r.tx}`} viewTransition onClick={() => haptic()} className="group/main -my-1 -ml-1 flex min-w-0 flex-1 items-center gap-3 rounded-xl py-1 pl-1" aria-label={`${r.name}, ${r.title}. Open receipt`}>
      {body}
    </Link>
  )
}

/** Nothing to show yet: a drawing and the one thing to do next. */
export function HistoryEmpty({ filter = 'all' }: { filter?: Filter }) {
  const nav = useNavigate()
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center text-dim">
      <EmptyArt kind="receipt" />
      <p className="mt-3 font-medium text-fg">{filter === 'in' ? 'No money in yet' : filter === 'out' ? 'No payments yet' : 'Nothing here yet'}</p>
      <p className="mt-1 max-w-xs text-sm">{filter === 'in' ? 'Share your code or @username and payments appear here.' : 'Payments you send and receive show up here.'}</p>
      <Button variant="primary" className="mt-4" onClick={() => nav(filter === 'in' ? '/app/receive' : '/app/pay')}>
        {filter === 'in' ? 'Add money' : 'Make your first payment'}
      </Button>
    </div>
  )
}

/** The history page: centred, filters, download, and a way back to Home. */
export default function HistoryPage() {
  const [params, setParams] = useSearchParams()
  const f = params.get('filter')
  const filter: Filter = f === 'in' || f === 'out' ? f : 'all'
  return (
    <div>
      <Link to="/app" className="mb-4 inline-flex items-center gap-1.5 rounded-full py-1.5 pr-3 text-sm font-medium text-dim hover:text-fg">
        <ArrowLeft className="size-4" /> Home
      </Link>
      <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">History</h1>
      <StellarGate>
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="card mt-5 rounded-[24px] p-3 sm:p-5">
          <div className="flex gap-1 rounded-full bg-raise p-1">
            {(['all', 'in', 'out'] as const).map((x) => (
              <button
                key={x}
                onClick={() => setParams(x === 'all' ? {} : { filter: x }, { replace: true })}
                className={cx('relative flex flex-1 items-center justify-center gap-1.5 rounded-full px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors sm:px-3', filter === x ? 'text-fg' : 'text-dim hover:text-fg')}
              >
                {filter === x && <motion.span layoutId="history-filter" className="absolute inset-0 rounded-full bg-panel shadow-[var(--k-shadow)]" transition={{ type: 'spring', stiffness: 460, damping: 36 }} />}
                <span className="relative flex items-center gap-1.5">
                  {x === 'in' && <ArrowDownLeft className="size-3.5 text-mint" />}
                  {x === 'out' && <ArrowUpRight className="size-3.5" />}
                  {x === 'all' ? 'All' : x === 'in' ? <><span className="sm:hidden">In</span><span className="hidden sm:inline">Money in</span></> : <><span className="sm:hidden">Out</span><span className="hidden sm:inline">Money out</span></>}
                </span>
              </button>
            ))}
          </div>
          <HistoryList filter={filter} />
        </motion.div>
      </StellarGate>
    </div>
  )
}

function HistoryList({ filter }: { filter: Filter }) {
  const { rows, tl } = useHistory()
  if (tl.needsSignIn) return <div className="pt-4"><SignInPrompt onSignIn={tl.signIn} what="your transaction history" /></div>
  if (tl.error && !tl.data) return <p className="pt-4 text-sm text-bad">{tl.error}</p>
  if (!tl.data) return <SkeletonLines lines={6} className="pt-4" />
  const list = rows.filter((r) => filter === 'all' || r.dir === filter)
  if (list.length === 0) return <HistoryEmpty filter={filter} />
  return (
    <PullToRefresh onRefresh={tl.reload}>
      <div className="flex items-center justify-between gap-2 px-1 pt-4">
        <p className="text-xs text-dim">
          {list.length} transaction{list.length === 1 ? '' : 's'}
        </p>
        <button onClick={() => downloadCsv(list, filter)} className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:bg-raise">
          <Download className="size-3.5" /> Download CSV
        </button>
      </div>
      <HistoryRows rows={list} />
    </PullToRefresh>
  )
}
