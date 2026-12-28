import { usePaymentNotes } from '../../lib/paymentNotes'
import { lookalikeOf } from '../../lib/lookalike'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { motion, useMotionValue, useTransform } from 'motion/react'
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Banknote, Check, Download, FileText, History, Receipt, ReceiptText, Repeat, Search } from 'lucide-react'
import { SignInPrompt, usePrivate, useStellarConfig } from '../../components/StellarGate'
import { Button, SkeletonLines, cx } from '../../components/ui'
import { Amount, Avatar, PullToRefresh, haptic } from '../../components/Pro'
import { KlyroEmpty } from '../../components/KlyroEmpty'
import { useMyUsername } from '../../components/Username'
import { toast, ErrorToast } from '../../components/Toast'
import { useWorth } from '../../lib/worth'
import { nameFor, payLink } from '../../lib/payees'
import { FROM_KLYRO, type FarSend, type Incoming, bridge, buy, short, starknet, starknetConfig, stellar, type BridgeOrder, type BuyOrder, type StellarAction, type TimelineItem } from '../../lib/stellar'
import { useStore } from '../../lib/store'
import { useRecentSends } from '../../lib/recentSends'
import { TxSheet } from '../../components/TxSheet'
import { StellarGate } from '../../components/StellarGate'

/** A payment you sent, read back as the transfer that was signed. */
function paidTransfer(e: TimelineItem) {
  const a = (e.detail as { action?: StellarAction } | null)?.action
  return e.kind === 'transfer' && a?.type === 'transfer' && ['USDC', 'XLM', 'STRK', 'ETH'].includes(a.asset) ? a : null
}

/** The Starknet part of the wallet's history: nothing (not an error) when Starknet is off. */
const starknetTimeline = async (a: string) => ((await starknetConfig()).enabled ? starknet.timeline(a) : { items: [] as TimelineItem[] })

/** Timeline kinds that move money out of the wallet. */
const OUT_KINDS = new Set(['transfer', 'bill', 'cashout', 'bridge'])

export interface Row {
  id: string
  /** A cross-chain send: where it went and what arrived there, for the subtitle. */
  via?: string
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
  /** USDC bought with naira: forwarded by Klyro's paymaster, so no person's face. */
  naira?: boolean
  /** Money in from an address made to look like this one you've paid (address poisoning). */
  lookalikeOf?: string
  /** 'back': money Klyro sent back. 'sent': the payment it sent back. */
  refund?: 'back' | 'sent'
  /** A naira purchase that ended as dollars: the coin that was asked for. */
  missed?: string
  /** The payment this gives back. */
  refundOf?: string | null
  /** Sent on another network, from the wallet's own account there: which one, and where to check it. */
  network?: string
  explorer?: string | null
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
export function useNgnPrices() {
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
  // One history for the whole wallet: Stellar and Starknet together.
  const tl = usePrivate(async (a) => {
    const [st, sn, far] = await Promise.all([stellar.timeline(a), starknetTimeline(a).catch(() => ({ items: [] as TimelineItem[] })), stellar.sends(a).catch(() => ({ items: [] as FarSend[] }))])
    return { far: far.items, items: [...st.items, ...sn.items.map((x) => ({ ...x, id: `sn-${x.id}` }))] }
  })
  const recent = useRecentSends()
  // Cross-chain sends: where each went (chain, token, recipient), to name the row after it.
  const [bridges, setBridges] = useState<Record<string, BridgeOrder>>({})
  useEffect(() => {
    if (address) bridge.list(address).then((r) => setBridges(Object.fromEntries(r.items.map((o) => [o.id, o]))), () => {})
    if (address) buy.list(address).then((r) => setBuys(r.items.filter((o) => o.to.chain !== 'stellar')), () => {})
  }, [address])
  // Tokens bought with naira that land on another chain: never on this account's timeline.
  const [buys, setBuys] = useState<BuyOrder[]>([])
  // Payments straight to the wallet (not through the deposit address) are read from the chain.
  const [incoming, setIncoming] = useState<Incoming[] | null>(null)
  useEffect(() => {
    if (!address) return
    let live = true
    Promise.all([
      stellar.incoming(address).then((r) => r.items, () => []),
      starknetConfig().then((c) => (c.enabled ? starknet.incoming(address).then((r) => r.items.filter((x) => x.at).map((x) => ({ ...x, at: x.at! })), () => []) : [])),
    ]).then(([a, b]) => live && setIncoming([...a, ...b]))
    return () => {
      live = false
    }
  }, [address])

  const paymaster = useStellarConfig()?.paymaster
  const rows = useMemo(() => {
    const who = (a: string) => nameFor(a, { contacts, stellarContacts: [] }) ?? short(a)
    const out: Row[] = []
    // Payments Klyro sent back, by their original transaction.
    const returned = new Set<string>()
    const seen = new Set<string>()
    // The payment to Klyro that funds a cross-chain send is part of that send, not a row of its own.
    const bridgePaid = new Map<string, { amount: string; asset: string; tx: string | null }>()
    for (const e of tl.data?.items ?? []) {
      const t = paidTransfer(e)
      const id = t?.memo && /^Bridge (brg_\w+)$/.exec(t.memo)?.[1]
      if (t && id) bridgePaid.set(id, { amount: t.amount, asset: t.asset, tx: e.tx })
    }
    for (const e of tl.data?.items ?? []) {
      const t = paidTransfer(e)
      if (t?.memo && /^Bridge brg_\w+$/.test(t.memo)) {
        if (e.tx) seen.add(e.tx)
        continue
      }
      const back = e.kind === 'deposit' && /^Returned /.test(e.title) ? (e.detail as { depositTx?: string } | null)?.depositTx : undefined
      if (back) returned.add(back)
      if (e.kind === 'bridge') {
        const d = (e.detail ?? {}) as { orderId?: string; recipient?: string; chainName?: string; symbol?: string; sent?: { amount: string; asset: string } }
        const o = d.orderId ? bridges[d.orderId] : undefined
        const chain = o?.to.chainName ?? d.chainName
        const to = o?.to.recipient ?? d.recipient
        const paid = d.orderId ? bridgePaid.get(d.orderId) : undefined
        const failed = e.status === 'failed'
        out.push({
          id: e.id,
          dir: 'out',
          kind: e.kind,
          // Named after who got it, like any other send; the chain and what arrived go underneath.
          name: to ? who(to) : chain ? `${failed ? 'Not sent' : 'Sent'} to ${chain}` : e.title,
          title: o ? `${o.expectedOut} ${o.to.symbol} on ${o.to.chainName} to ${short(o.to.recipient)}` : to ? `To ${short(to)}${chain ? ` on ${chain}` : ''}` : e.title,
          via: chain ? `${chain}${to ? ` to ${short(to)}` : ''}` : undefined,
          at: Date.parse(e.at),
          status: e.status,
          // The payment the person made, so the details show its ID and receipt.
          tx: paid?.tx ?? e.tx,
          refund: o?.status === 'refunded' ? 'sent' : undefined,
          amount: paid?.amount ?? o?.amount ?? d.sent?.amount,
          asset: paid?.asset ?? o?.asset ?? d.sent?.asset,
          party: to,
        })
        if (e.tx) seen.add(e.tx)
        continue
      }
      // GNOT bought from or sold to Klyro, or arrived from Solana: the title says which, the amount is what came in.
      if (e.kind === 'gnot') {
        const got = (e.detail as { received?: { amount: string; asset: string } } | null)?.received
        out.push({ id: e.id, dir: 'in', kind: 'gnot', name: e.title.replace(/ for .*$/, ''), title: e.title, at: Date.parse(e.at), status: e.status, tx: e.tx, amount: got?.amount, asset: got?.asset })
        if (e.tx) seen.add(e.tx)
        continue
      }
      if (e.kind === 'deposit' && /^Returned /.test(e.title)) {
        const m = /([\d.]+)\s+(USDC|XLM)/.exec(e.title)
        out.push({ id: e.id, dir: 'in', kind: 'deposit', name: 'Klyro refund', title: e.title, at: Date.parse(e.at), status: e.status, tx: e.tx, amount: m?.[1], asset: m?.[2], refund: 'back' })
        if (e.tx) seen.add(e.tx)
      } else if (e.kind === 'deposit') {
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
    // What a swap paid out comes back from the pool: name it as the swap, not as money from a stranger.
    const swaps = new Map((tl.data?.items ?? []).flatMap((e) => {
      const a = (e.detail as { action?: { type?: string; from?: string; amount?: string } } | null)?.action
      return e.tx && a?.type === 'swap' && a.from && a.amount ? [[e.tx, { from: a.from, amount: a.amount }] as const] : []
    }))
    for (const i of incoming ?? []) {
      if (seen.has(i.tx)) continue
      seen.add(i.tx)
      const amount = i.amount.replace(/\.?0+$/, '')
      if (paymaster && i.from === paymaster) {
        const back = i.why === 'refund'
        if (back && i.refundOf) returned.add(i.refundOf)
        out.push({ id: `in-${i.tx}-${i.from}`, dir: 'in', kind: back ? 'deposit' : 'transfer', name: i.why ? FROM_KLYRO[i.why] : 'From Klyro', title: back ? `${amount} ${i.asset} refunded` : i.why === 'bought' ? `${amount} ${i.asset} bought with naira` : `${amount} ${i.asset} from Klyro`, at: Date.parse(i.at), status: 'confirmed', tx: i.tx, amount, asset: i.asset, party: i.from, naira: i.why === 'bought', refund: back ? 'back' : undefined, refundOf: i.refundOf })
        continue
      }
      const swap = swaps.get(i.tx)
      if (swap && i.asset !== swap.from) {
        out.push({ id: `in-${i.tx}-${i.from}`, dir: 'in', kind: 'swap', name: `${swap.from} to ${i.asset}`, title: `${swap.amount} ${swap.from} swapped for ${amount} ${i.asset}`, at: Date.parse(i.at), status: 'confirmed', tx: i.tx, amount, asset: i.asset })
        continue
      }
      out.push({ id: `in-${i.tx}-${i.from}`, dir: 'in', kind: 'transfer', name: who(i.from), title: `${amount} ${i.asset} from ${who(i.from)}`, at: Date.parse(i.at), status: 'confirmed', tx: i.tx, amount, asset: i.asset, party: i.from })
    }
    // Sent from this wallet's own accounts on Base, Monad, Ethereum or Sui.
    for (const f of tl.data?.far ?? [])
      out.push({ id: `far-${f.id}`, dir: 'out', kind: 'transfer', name: f.link ? 'Claim link' : who(f.to), title: f.link ? `${f.amount} ${f.asset} put in a claim link on ${f.network}` : `${f.amount} ${f.asset} to ${short(f.to)} on ${f.network}`, via: `on ${f.network}${f.link === 'claimed' ? ', claimed' : f.link === 'open' ? ', not claimed yet' : ''}`, refund: f.link === 'cancelled' ? 'sent' : undefined, at: Date.parse(f.at), status: f.status, tx: f.tx, amount: f.amount, asset: f.asset, party: f.to, network: f.network, explorer: f.explorer })
    for (const o of buys) {
      if (o.stage === 'AWAITING_DEPOSIT') continue
      const amount = o.expectedOut ? String(+o.expectedOut) : undefined
      if (o.stage === 'REFUNDED' && o.refund) {
        // The coin couldn't be delivered and the dollars came instead: one row for it, not a failure beside a refund.
        const usdc = String(+o.refund.usdc)
        const twin = out.findIndex((r) => r.dir === 'in' && !!r.tx && r.tx === o.refund!.tx)
        if (twin >= 0) out.splice(twin, 1)
        out.push({ id: `buy-${o.id}`, dir: 'in', kind: 'transfer', name: 'Bought with naira', title: `${usdc} USDC bought with naira, instead of ${o.to.symbol}`, via: `USDC, not ${o.to.symbol}`, at: Date.parse(o.createdAt), status: 'confirmed', tx: o.refund.tx, amount: usdc, asset: 'USDC', naira: true, ngn: Number(o.amountNgn), missed: o.to.symbol })
        continue
      }
      const status = o.stage === 'COMPLETED' ? 'confirmed' : o.stage === 'FAILED' || o.stage === 'REFUNDED' ? 'failed' : 'pending'
      out.push({ id: `buy-${o.id}`, dir: 'in', kind: 'transfer', name: 'Bought with naira', title: `${amount ?? ''} ${o.to.symbol} bought with naira`.trim(), via: o.to.chainName, at: Date.parse(o.createdAt), status, tx: null, amount, asset: o.to.symbol, party: o.to.recipient, naira: true, ngn: Number(o.amountNgn) })
    }
    // Just sent from this tab: show it now, until the timeline lists it.
    for (const r of recent) {
      if (seen.has(r.hash)) continue
      const name = who(r.to)
      out.push({ id: `sent-${r.hash}`, dir: 'out', kind: 'transfer', name, title: `${r.amount} ${r.asset} to ${name}`, at: r.at, status: 'confirmed', tx: r.hash, again: payLink({ to: r.to, amount: r.amount, unit: r.asset }), amount: r.amount, asset: r.asset, party: r.to })
    }
    // Money in from an address that imitates one you've paid: almost always address poisoning.
    const paid = new Set(out.filter((r) => r.dir === 'out' && r.party).map((r) => r.party!))
    return out
      .sort((a, b) => b.at - a.at)
      .map((r) => (r.dir === 'out' && r.tx && returned.has(r.tx) ? { ...r, refund: 'sent' as const } : r))
      .map((r) => {
        const of = r.dir === 'in' && r.party && !paid.has(r.party) ? lookalikeOf(r.party, paid) : null
        return of ? { ...r, lookalikeOf: of } : r
      })
  }, [bridges, buys, tl.data, incoming, contacts, recent, paymaster])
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

/** Payment rows grouped by day: a face, who, when, and the amount in naira. Tap a row for its details. */
export function HistoryRows({ rows, actions = true }: { rows: Row[]; actions?: boolean }) {
  const price = useNgnPrices()
  const [open, setOpen] = useState<Row | null>(null)
  const notes = usePaymentNotes()
  const ngnOf = (r: Row) => {
    const per = price(r.asset)
    return r.ngn ?? (r.amount && per ? Number(r.amount) * per : null)
  }
  const close = useCallback(() => setOpen(null), [])
  return (
    <>
      <ul>
        {rows.map((r, i) => {
          const day = dayLabel(r.at)
          const head = i === 0 || dayLabel(rows[i - 1].at) !== day
          const ngn = ngnOf(r)
          const sub = r.amount && r.asset ? `${r.dir === 'out' ? '−' : '+'}${r.amount} ${r.asset}` : undefined
          return (
            <li key={r.id}>
              {head && <p className="px-1 pt-4 pb-1.5 text-xs font-medium text-faint first:pt-1">{day}</p>}
              <SwipeRow r={r} onOpen={() => setOpen(r)}>
                <button type="button" onClick={() => (haptic(), setOpen(r))} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left" aria-label={`${r.name}, ${r.title}. Show details`}>
                  <RowFace r={r} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={cx('truncate text-sm font-medium', r.status === 'failed' && 'text-bad')}>{r.name}</span>
                      {r.refund && <span className="shrink-0 rounded-md border border-warn/40 px-1.5 text-xs font-medium text-warn">{r.refund === 'back' ? 'Refund' : 'Refunded'}</span>}
                      {r.lookalikeOf && <span className="shrink-0 rounded-md border border-bad/40 px-1.5 text-xs font-medium text-bad">Likely scam</span>}
                    </span>
                    <span className="block truncate text-xs text-dim">
                      {new Date(r.at).toLocaleTimeString(undefined, { timeStyle: 'short' })}, {r.refund === 'back' ? 'Sent back to you' : r.kind === 'swap' ? 'Swapped' : r.dir === 'in' ? 'Received' : r.kind === 'bill' ? 'Bill' : r.kind === 'cashout' ? 'Cash out' : 'Sent'}
                      {r.via ? ` ${r.via}` : ''}
                      {r.status === 'failed' ? ', failed' : r.status === 'pending' ? ', pending' : ''}
                    </span>
                    {(notes[r.id]?.note || notes[r.id]?.tag) && (
                      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs">
                        {notes[r.id]!.tag && <span className="shrink-0 rounded-md bg-raise px-1.5 font-medium text-fg">{notes[r.id]!.tag}</span>}
                        {notes[r.id]!.note && <span className="truncate text-dim">Ref: {notes[r.id]!.note}</span>}
                      </span>
                    )}
                  </span>
                </button>
                {actions && r.again && (
                  <Link to={r.again} className="hidden shrink-0 items-center gap-1 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:bg-raise sm:flex" aria-label={`Pay ${r.name} again`}>
                    <Repeat className="size-3.5" /> Again
                  </Link>
                )}
                {ngn !== null || sub ? <Amount ngn={ngn} sub={sub} dir={r.dir} size="sm" /> : <span className="max-w-[40%] truncate text-right text-xs text-dim">{r.title}</span>}
              </SwipeRow>
            </li>
          )
        })}
      </ul>
      <TxSheet row={open} ngn={open ? ngnOf(open) : null} onClose={close} />
    </>
  )
}

function RowFace({ r }: { r: Row }) {
  const icon = r.kind === 'bill' ? <Receipt className="size-4" /> : r.kind === 'cashout' || r.naira ? <Banknote className="size-4" /> : null
  return (
    <span className="relative">
      {icon ? <span className="grid size-10 place-items-center rounded-full bg-raise text-dim">{icon}</span> : <Avatar seed={r.party ?? r.name} name={r.name} />}
      <span className={cx('absolute -right-0.5 -bottom-0.5 grid size-4.5 place-items-center rounded-full border-2 border-[var(--k-panel)]', r.status === 'failed' ? 'bg-bad text-white' : r.dir === 'in' ? 'bg-mint text-white' : 'bg-fg text-ink')}>
        {r.dir === 'in' ? <ArrowDownLeft className="size-2.5" strokeWidth={3} /> : <ArrowUpRight className="size-2.5" strokeWidth={3} />}
      </span>
    </span>
  )
}

const SWIPE = 72
const coarse = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches

/**
 * On touch screens a row slides sideways: swipe left to pay the same person again, swipe right
 * to open the details. Mouse users get the same actions from the row and its buttons.
 */
function SwipeRow({ r, onOpen, children }: { r: Row; onOpen: () => void; children: ReactNode }) {
  const nav = useNavigate()
  const x = useMotionValue(0)
  const leftOpacity = useTransform(x, [0, SWIPE], [0, 1])
  const rightOpacity = useTransform(x, [-SWIPE, 0], [1, 0])
  const [touch] = useState(coarse)
  const row = <div className="flex items-center gap-3 rounded-2xl bg-panel px-1 py-2">{children}</div>
  if (!touch) return row
  return (
    <div className="relative overflow-hidden rounded-2xl">
      <motion.span style={{ opacity: leftOpacity }} aria-hidden className="absolute inset-y-0 left-0 flex items-center gap-1.5 pl-4 text-xs font-medium text-dim">
        <ReceiptText className="size-4" /> Details
      </motion.span>
      {r.again && (
        <motion.span style={{ opacity: rightOpacity }} aria-hidden className="absolute inset-y-0 right-0 flex items-center gap-1.5 pr-4 text-xs font-medium text-acid-ink">
          Pay again <Repeat className="size-4" />
        </motion.span>
      )}
      <motion.div
        style={{ x }}
        drag="x"
        dragDirectionLock
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={{ left: r.again ? 0.5 : 0.08, right: 0.5 }}
        onDragEnd={(_, i) => {
          if (i.offset.x > SWIPE) (haptic(), onOpen())
          else if (i.offset.x < -SWIPE && r.again) (haptic(), nav(r.again))
        }}
        className="relative"
      >
        {row}
      </motion.div>
    </div>
  )
}

/** Nothing to show yet: the Klyro face and the one thing to do next. */
export function HistoryEmpty({ filter = 'all' }: { filter?: Filter }) {
  const nav = useNavigate()
  const [me] = useMyUsername()
  const handle = me?.name ? `@${me.name}` : null
  const share = async () => {
    const url = `${location.origin}/app/pay?to=${handle ?? ''}`
    const text = handle ? `Pay me on Klyro: ${handle}` : 'Pay me on Klyro'
    try {
      if (navigator.share) await navigator.share({ text, url })
      else (await navigator.clipboard.writeText(`${text} ${url}`), toast.success('Copied', 'Paste it in any chat.'))
    } catch {
      /* closed */
    }
  }
  return (
    <KlyroEmpty
      title={filter === 'in' ? 'No money in yet' : filter === 'out' ? 'Nothing sent yet' : 'No payments yet'}
      action={
        filter !== 'out' && handle ? (
          <Button variant="primary" onClick={share}>
            Share {handle}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => nav(filter === 'in' ? '/app/receive' : '/app/pay')}>
            {filter === 'in' ? 'Add money' : 'Make your first payment'}
          </Button>
        )
      }
    >
      {filter === 'out' ? 'Payments you send show up here.' : handle ? `Share your Klyro ID and the money people send you lands here.` : 'Payments you send and receive show up here.'}
    </KlyroEmpty>
  )
}

const naira0 = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', notation: 'compact', maximumFractionDigits: 1 })

/** The In and Out tabs show what came in or went out and how many payments, for everything not failed. Swaps only change which token you hold, so they are left out. */
function HistoryBody({ filter, setFilter }: { filter: Filter; setFilter: (f: Filter) => void }) {
  const history = useHistory()
  const price = useNgnPrices()
  const totals = (dir: 'in' | 'out') => {
    const mine = history.rows.filter((r) => r.dir === dir && r.status !== 'failed' && r.kind !== 'swap')
    const ngn = mine.reduce((sum, r) => {
      const per = price(r.asset)
      return sum + (r.ngn ?? (r.amount && per ? Number(r.amount) * per : 0))
    }, 0)
    return { n: mine.length, ngn }
  }
  const ready = !!history.tl.data
  // Money out this month, by the tags the person gave their payments.
  const notes = usePaymentNotes()
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime()
  const byTag = new Map<string, number>()
  for (const r of history.rows) {
    const tag = notes[r.id]?.tag
    if (!tag || r.dir !== 'out' || r.status === 'failed' || r.at < monthStart) continue
    const per = price(r.asset)
    byTag.set(tag, (byTag.get(tag) ?? 0) + (r.ngn ?? (r.amount && per ? Number(r.amount) * per : 0)))
  }
  const tags = [...byTag.entries()].sort((a, b) => b[1] - a[1])
  const tabs = [
    { id: 'all' as const, label: 'All' },
    { id: 'in' as const, label: 'Money in', short: 'In', Icon: ArrowDownLeft, ...totals('in') },
    { id: 'out' as const, label: 'Money out', short: 'Out', Icon: ArrowUpRight, ...totals('out') },
  ]
  return (
    <>
      <div role="tablist" aria-label="Show" className="isolate grid grid-cols-3 gap-1 rounded-2xl bg-raise p-1 sm:rounded-full">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={filter === t.id}
            onClick={() => setFilter(t.id)}
            className={cx('relative flex min-h-12 min-w-0 flex-col items-center justify-center rounded-xl px-1 py-1.5 transition-colors sm:rounded-full', filter === t.id ? 'text-fg' : 'text-dim hover:text-fg')}
          >
            {filter === t.id && <motion.span layoutId="history-filter" aria-hidden className="absolute inset-0 -z-10 rounded-xl bg-panel shadow-[var(--k-shadow-1)] ring-1 ring-line sm:rounded-full" transition={{ type: 'spring', stiffness: 460, damping: 36 }} />}
            <span className={cx('flex items-center gap-1.5 text-sm whitespace-nowrap', filter === t.id ? 'font-semibold' : 'font-medium')}>
              {'Icon' in t && <t.Icon className={cx('size-3.5', t.id === 'in' ? 'text-mint' : 'text-dim')} />}
              {'short' in t ? <><span className="sm:hidden">{t.short}</span><span className="hidden sm:inline">{t.label}</span></> : t.label}
            </span>
            {'n' in t && ready && t.n > 0 && (
              <span className="num max-w-full truncate text-xs font-normal text-dim">
                {t.ngn > 0 ? `${t.id === 'in' ? '+' : '−'}${naira0.format(t.ngn)} · ` : ''}
                {t.n}
              </span>
            )}
          </button>
        ))}
      </div>
      {tags.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 px-1 text-xs">
          <span className="text-faint">Out this month by tag</span>
          {tags.map(([t, n]) => (
            <span key={t} className="rounded-full bg-raise px-2.5 py-1">
              <span className="font-medium">{t}</span> <span className="num text-dim">{naira0.format(n)}</span>
            </span>
          ))}
        </div>
      )}
      <HistoryList filter={filter} history={history} />
    </>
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
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="card mt-5 p-3 sm:p-5">
          <HistoryBody filter={filter} setFilter={(x) => setParams(x === 'all' ? {} : { filter: x }, { replace: true })} />
        </motion.div>
      </StellarGate>
    </div>
  )
}

const startOfWeek = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return d.getTime()
}
const startOfMonth = () => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}

/** Quick filters. All the ones that are on must match. */
const CHIPS: { id: string; label: string; dir?: 'in' | 'out'; test: (r: Row) => boolean }[] = [
  { id: 'week', label: 'This week', test: (r) => r.at >= startOfWeek() },
  { id: 'month', label: 'This month', test: (r) => r.at >= startOfMonth() },
  { id: 'bills', label: 'Bills', dir: 'out', test: (r) => r.kind === 'bill' },
  { id: 'cashout', label: 'Cash out', dir: 'out', test: (r) => r.kind === 'cashout' },
  { id: 'failed', label: 'Failed', test: (r) => r.status === 'failed' },
]

/** Free-text search across who, what, amount, asset and address. "5000" finds ₦5,000 too. */
function matches(r: Row, q: string) {
  const t = q.trim().toLowerCase()
  if (!t) return true
  const digits = t.replace(/[₦,\s]/g, '')
  const hay = [r.name, r.title, r.amount, r.asset, r.party, r.ngn !== undefined ? String(Math.round(r.ngn)) : ''].join(' ').toLowerCase()
  return hay.includes(t) || (/^[\d.]+$/.test(digits) && hay.replace(/,/g, '').includes(digits))
}

function HistoryList({ filter, history }: { filter: Filter; history: ReturnType<typeof useHistory> }) {
  const { rows, tl } = history
  const [q, setQ] = useState('')
  const [chips, setChips] = useState<string[]>([])
  if (tl.needsSignIn) return <div className="pt-4"><SignInPrompt onSignIn={tl.signIn} what="your transaction history" /></div>
  if (tl.error && !tl.data) return <><ErrorToast message={tl.error} title="History" /><p className="pt-4 text-sm text-dim">Nothing to show right now.</p></>
  if (!tl.data) return <SkeletonLines lines={6} className="pt-4" />
  const base = rows.filter((r) => filter === 'all' || r.dir === filter)
  if (base.length === 0) return <HistoryEmpty filter={filter} />
  const list = base.filter((r) => matches(r, q) && CHIPS.filter((c) => chips.includes(c.id)).every((c) => c.test(r)))
  const toggle = (id: string) => setChips((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))
  return (
    <PullToRefresh onRefresh={tl.reload}>
      <div className="space-y-2.5 pt-4">
        <label className="flex h-11 items-center gap-2.5 rounded-full border border-line bg-ink px-4 focus-within:border-acid-ink">
          <Search className="size-4 shrink-0 text-faint" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, amount or note"
            aria-label="Search history"
            className="h-full w-full min-w-0 bg-transparent text-sm placeholder:text-faint focus:outline-none"
          />
        </label>
        <div className="flex flex-wrap gap-1.5 pb-0.5" role="group" aria-label="Filters">
          {CHIPS.filter((c) => !c.dir || filter === 'all' || c.dir === filter).map((c) => {
            const on = chips.includes(c.id)
            return (
              <button key={c.id} type="button" aria-pressed={on} onClick={() => toggle(c.id)} className={cx('flex shrink-0 items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors', on ? 'border-fg bg-fg text-ink' : 'border-line text-dim hover:text-fg')}>
                {on && <Check className="size-3" strokeWidth={3} />}
                {c.label}
              </button>
            )
          })}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 px-1 pt-3">
        <p className="text-xs text-dim" aria-live="polite">
          {list.length} transaction{list.length === 1 ? '' : 's'}
          {list.length !== base.length && ` of ${base.length}`}
        </p>
        <span className="flex gap-1.5">
          <Link to="/app/statement" className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:bg-raise">
            <FileText className="size-3.5" /> Statement
          </Link>
          <button onClick={() => downloadCsv(list, filter)} className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:bg-raise">
            <Download className="size-3.5" /> CSV
          </button>
        </span>
      </div>
      {list.length ? (
        <HistoryRows rows={list} />
      ) : (
        <div className="py-10 text-center text-sm text-dim">
          Nothing matches.{' '}
          <button onClick={() => (setQ(''), setChips([]))} className="font-medium text-fg underline underline-offset-2">
            Clear filters
          </button>
        </div>
      )}
    </PullToRefresh>
  )
}
