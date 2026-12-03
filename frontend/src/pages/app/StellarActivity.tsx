import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDownLeft, ArrowUpRight, Download, History, ReceiptText, Repeat, X } from 'lucide-react'
import { SignInPrompt, usePrivate } from '../../components/StellarGate'
import { Empty, SkeletonLines, cx } from '../../components/ui'
import { nameFor, payLink } from '../../lib/payees'
import { short, stellar, type StellarAction, type TimelineItem } from '../../lib/stellar'
import { useStore } from '../../lib/store'

/** A payment you sent, read back as the transfer that was signed. */
function paidTransfer(e: TimelineItem) {
  const a = (e.detail as { action?: StellarAction } | null)?.action
  return e.kind === 'transfer' && a?.type === 'transfer' && (a.asset === 'USDC' || a.asset === 'XLM') ? a : null
}

/** Timeline kinds that move money out of the wallet. */
const OUT_KINDS = new Set(['transfer', 'bill', 'cashout', 'bridge'])

interface Row {
  id: string
  dir: 'in' | 'out'
  title: string
  at: number
  status: string
  tx: string | null
  again?: string
  /** For the download: amount, asset and the other party, when known. */
  amount?: string
  asset?: string
  party?: string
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

/** "History" beside the balance on Home. Opens a drawer with money in and out. /app?history=1 opens it directly. */
export function HistoryButton({ className }: { className?: string }) {
  const [params, setParams] = useSearchParams()
  const open = params.get('history') !== null
  const set = (on: boolean) =>
    setParams(
      (p) => {
        if (on) p.set('history', params.get('history') || 'all')
        else p.delete('history')
        return p
      },
      { replace: !on },
    )
  return (
    <>
      <button onClick={() => set(true)} className={cx('flex h-9 items-center gap-1.5 rounded-full border border-line px-3.5 text-sm font-medium hover:border-acid', className)}>
        <History className="size-4" /> History
      </button>
      <AnimatePresence>{open && <HistoryDrawer initial={(params.get('history') as Filter) || 'all'} onClose={() => set(false)} />}</AnimatePresence>
    </>
  )
}

function HistoryDrawer({ initial, onClose }: { initial: Filter; onClose: () => void }) {
  const [filter, setFilter] = useState<Filter>(['all', 'in', 'out'].includes(initial) ? initial : 'all')
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-40 bg-ink/60 backdrop-blur-sm" />
      <motion.aside
        role="dialog"
        aria-modal
        aria-label="Transaction history"
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'spring', stiffness: 320, damping: 34 }}
        className="card fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col rounded-none sm:inset-y-3 sm:right-3 sm:rounded-[24px]"
      >
        <div className="flex items-center justify-between p-5 pb-3">
          <h2 className="font-display text-xl font-semibold">Transaction history</h2>
          <button onClick={onClose} className="grid size-9 place-items-center rounded-full bg-raise" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mx-5 flex gap-1 rounded-full bg-raise p-1">
          {(['all', 'in', 'out'] as const).map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={cx('flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-sm', filter === f ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
              {f === 'in' && <ArrowDownLeft className="size-3.5 text-mint" />}
              {f === 'out' && <ArrowUpRight className="size-3.5" />}
              {f === 'all' ? 'All' : f === 'in' ? 'Money in' : 'Money out'}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5 pt-3">
          <HistoryList filter={filter} />
        </div>
      </motion.aside>
    </>
  )
}

function HistoryList({ filter }: { filter: Filter }) {
  const address = useStore((s) => s.stellar?.address)
  const contacts = useStore((s) => s.contacts)
  const tl = usePrivate((a) => stellar.timeline(a))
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
        out.push({ id: e.id, dir: 'in', title: e.title, at: Date.parse(e.at), status: e.status, tx: e.tx, amount: m?.[1], asset: m?.[2], party: (e.detail as { from?: string } | null)?.from })
        if (e.tx) seen.add(e.tx)
      } else if (OUT_KINDS.has(e.kind)) {
        out.push({ id: e.id, dir: 'out', title: t ? `${t.amount} ${t.asset} to ${who(t.to)}` : e.title, at: Date.parse(e.at), status: e.status, tx: e.tx, again: t && e.status === 'confirmed' ? payLink({ to: t.to, amount: t.amount, unit: t.asset as 'USDC' | 'XLM' }) : undefined, amount: t?.amount, asset: t?.asset, party: t?.to })
        if (e.tx) seen.add(e.tx)
      }
    }
    for (const i of incoming ?? []) {
      if (seen.has(i.tx)) continue
      seen.add(i.tx)
      out.push({ id: `in-${i.tx}-${i.from}`, dir: 'in', title: `${i.amount.replace(/\.?0+$/, '')} ${i.asset} from ${who(i.from)}`, at: Date.parse(i.at), status: 'confirmed', tx: i.tx, amount: i.amount.replace(/\.?0+$/, ''), asset: i.asset, party: i.from })
    }
    return out.sort((a, b) => b.at - a.at)
  }, [tl.data, incoming, contacts])

  if (tl.needsSignIn) return <SignInPrompt onSignIn={tl.signIn} what="your transaction history" />
  if (tl.error && !tl.data) return <p className="text-sm text-bad">{tl.error}</p>
  if (!tl.data) return <SkeletonLines lines={6} />
  const list = rows.filter((r) => filter === 'all' || r.dir === filter)
  if (list.length === 0)
    return (
      <Empty icon={<History className="size-5" />} title={filter === 'in' ? 'No money in yet' : filter === 'out' ? 'No money out yet' : 'Nothing yet'}>
        Payments you send and receive show up here.
      </Empty>
    )

  const dayOf = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  return (
    <>
    <div className="flex items-center justify-between gap-2 pb-1">
      <p className="text-xs text-dim">
        {list.length} transaction{list.length === 1 ? '' : 's'}
      </p>
      <button onClick={() => downloadCsv(list, filter)} className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:border-acid">
        <Download className="size-3.5" /> Download CSV
      </button>
    </div>
    <ul>
      {list.map((r, i) => {
        const day = dayOf(r.at)
        const head = i === 0 || dayOf(list[i - 1].at) !== day
        return (
          <li key={r.id}>
            {head && <p className="pt-3 pb-1 text-xs font-medium text-faint">{day}</p>}
            <div className="flex items-center gap-3 py-2.5">
              <span className={cx('grid size-9 shrink-0 place-items-center rounded-full', r.status === 'failed' ? 'bg-bad/15 text-bad' : r.dir === 'in' ? 'bg-mint/15 text-mint' : 'bg-raise text-dim')}>
                {r.dir === 'in' ? <ArrowDownLeft className="size-4" /> : <ArrowUpRight className="size-4" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cx('block truncate text-sm', r.status === 'failed' && 'text-bad')}>{r.title}</span>
                <span className="block text-xs text-dim">
                  {r.dir === 'in' ? 'In' : 'Out'} · {new Date(r.at).toLocaleTimeString(undefined, { timeStyle: 'short' })}
                  {r.status === 'failed' ? ' · failed' : r.status === 'pending' ? ' · pending' : ''}
                  {r.tx && r.dir === 'out' && r.status === 'confirmed' && (
                    <Link to={`/receipt/${r.tx}`} className="ml-2 inline-flex items-center gap-0.5 text-acid-ink">
                      <ReceiptText className="size-3" /> receipt
                    </Link>
                  )}
                </span>
              </span>
              {r.again && (
                <Link to={r.again} className="flex shrink-0 items-center gap-1 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:border-acid">
                  <Repeat className="size-3.5" /> Pay again
                </Link>
              )}
            </div>
          </li>
        )
      })}
    </ul>
    </>
  )
}
