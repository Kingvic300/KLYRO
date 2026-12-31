/** Every payment in and out, newest first: the account's timeline, what arrived on the network, and sends from other networks. */
import { lookalikeOf } from '@klyro/web/lookalike'
import { useEffect, useMemo } from 'react'
import { short } from './format'
import { klyro } from './klyro'
import { nameFor, usePeople, type Person } from './people'
import { onMoneyMoved, useQuery } from './query'
import { useSession } from './session'
import type { FarSend, Incoming, StellarAction, TimelineItem } from './types'

export interface Row {
  id: string
  dir: 'in' | 'out'
  kind: string
  name: string
  title: string
  /** "on Base", for a payment on another network. */
  via?: string
  at: number
  status: 'pending' | 'confirmed' | 'failed'
  tx: string | null
  explorer?: string | null
  amount?: string
  asset?: string
  party?: string
  ngn?: number
  /** This money was sent back, or is money coming back. */
  refund?: 'back' | 'sent'
  /** From an address made to look like one you have paid. */
  lookalike?: boolean
}

const OUT = new Set(['transfer', 'bill', 'cashout', 'bridge'])
const FROM_KLYRO: Record<string, string> = { refund: 'Klyro refund', bought: 'Bought with naira', swapped: 'Swapped to your balance', payout: 'Paid through Klyro' }
const trim = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s)

export function historyRows(d: { timeline: TimelineItem[]; incoming: Incoming[]; sends: FarSend[]; people: Person[]; paymaster?: string }): Row[] {
  const who = (a: string) => nameFor(a, d.people) ?? short(a)
  const rows: Row[] = []
  const seen = new Set<string>()
  const returned = new Set<string>()
  const swaps = new Map<string, { from: string; amount: string }>()
  const actionOf = (e: TimelineItem) => (e.detail as { action?: StellarAction } | null)?.action
  // What Klyro was paid to send to another network belongs to that send, not on a row of its own.
  const forBridge = new Map<string, { amount: string; asset: string; tx: string | null }>()
  for (const e of d.timeline) {
    const a = actionOf(e)
    const id = a?.type === 'transfer' && /^Bridge (brg_\w+)$/.exec(a.memo ?? '')?.[1]
    if (id && a?.type === 'transfer') forBridge.set(id, { amount: a.amount, asset: a.asset, tx: e.tx })
    if (a?.type === 'swap' && e.tx) swaps.set(e.tx, { from: a.from, amount: a.amount })
  }
  for (const e of d.timeline) {
    const base = { id: e.id, kind: e.kind, title: e.title, at: Date.parse(e.at), status: e.status, tx: e.tx, explorer: e.explorer }
    const a = actionOf(e)
    if (a?.type === 'transfer' && /^Bridge brg_\w+$/.test(a.memo ?? '')) {
      if (e.tx) seen.add(e.tx)
      continue
    }
    if (e.kind === 'deposit') {
      const m = /([\d.]+)\s+(USDC|XLM)/.exec(e.title)
      const back = /^Returned /.test(e.title)
      const detail = e.detail as { from?: string; depositTx?: string } | null
      if (back && detail?.depositTx) returned.add(detail.depositTx)
      rows.push({ ...base, dir: 'in', name: back ? 'Klyro refund' : detail?.from ? who(detail.from) : 'Deposit', amount: m?.[1], asset: m?.[2], party: back ? undefined : detail?.from, refund: back ? 'back' : undefined })
    } else if (e.kind === 'gnot') {
      const got = (e.detail as { received?: { amount: string; asset: string } } | null)?.received
      rows.push({ ...base, dir: 'in', name: e.title.replace(/ for .*$/, ''), amount: got?.amount, asset: got?.asset })
    } else if (OUT.has(e.kind)) {
      const t = a?.type === 'transfer' ? a : null
      const b = e.kind === 'bridge' ? ((e.detail ?? {}) as { orderId?: string; recipient?: string; chainName?: string; sent?: { amount: string; asset: string } }) : null
      const paid = b?.orderId ? forBridge.get(b.orderId) : undefined
      const naira = /₦\s?([\d,]+(?:\.\d+)?)/.exec(e.title)
      rows.push({
        ...base,
        dir: 'out',
        name: e.kind === 'cashout' ? 'Cash out to bank' : e.kind === 'bill' ? e.title.split(/ delivered| failed|:/)[0]! : b ? (b.recipient ? who(b.recipient) : 'Sent to another network') : t ? who(t.to) : e.title,
        via: b?.chainName ? `on ${b.chainName}` : undefined,
        tx: paid?.tx ?? e.tx,
        amount: paid?.amount ?? b?.sent?.amount ?? t?.amount,
        asset: paid?.asset ?? b?.sent?.asset ?? t?.asset,
        party: b?.recipient ?? (e.kind === 'transfer' ? t?.to : undefined),
        ngn: !t && naira ? Number(naira[1]!.replace(/,/g, '')) : undefined,
      })
    } else continue
    if (e.tx) seen.add(e.tx)
  }
  for (const i of d.incoming) {
    if (seen.has(i.tx)) continue
    seen.add(i.tx)
    const amount = trim(i.amount)
    const base = { id: `in-${i.tx}`, dir: 'in' as const, at: Date.parse(i.at), status: 'confirmed' as const, tx: i.tx, amount, asset: i.asset }
    const swap = swaps.get(i.tx)
    if (d.paymaster && i.from === d.paymaster) {
      if (i.why === 'refund' && i.refundOf) returned.add(i.refundOf)
      const name = (i.why && FROM_KLYRO[i.why]) || 'From Klyro'
      rows.push({ ...base, kind: 'transfer', name, title: `${amount} ${i.asset}: ${name}`, refund: i.why === 'refund' ? 'back' : undefined })
    } else if (swap && i.asset !== swap.from) rows.push({ ...base, kind: 'swap', name: `${swap.from} to ${i.asset}`, title: `${swap.amount} ${swap.from} swapped for ${amount} ${i.asset}` })
    else rows.push({ ...base, kind: 'transfer', name: who(i.from), title: `${amount} ${i.asset} from ${who(i.from)}`, party: i.from })
  }
  for (const f of d.sends)
    rows.push({ id: `far-${f.id}`, dir: 'out', kind: 'transfer', name: f.link ? 'Claim link' : who(f.to), title: `${f.amount} ${f.asset} on ${f.network}`, via: `on ${f.network}`, at: Date.parse(f.at), status: f.status, tx: null, explorer: f.explorer, amount: f.amount, asset: f.asset, party: f.link ? undefined : f.to })

  const paid = new Set(rows.filter((r) => r.dir === 'out' && r.party).map((r) => r.party!))
  return rows
    .map((r) => (r.dir === 'out' && r.tx && returned.has(r.tx) ? { ...r, refund: 'sent' as const } : r))
    .map((r) => (r.dir === 'in' && r.party && !paid.has(r.party) && lookalikeOf(r.party, paid) ? { ...r, lookalike: true } : r))
    .sort((a, b) => b.at - a.at)
}

export function useHistory() {
  const s = useSession()
  const people = usePeople()
  const address = s?.address
  const q = useQuery(
    s?.token ? `history:${address}` : null,
    async () => {
      const [t, i, f, c] = await Promise.all([klyro.timeline(address!), klyro.incoming(address!).catch(() => ({ items: [] })), klyro.sends(address!).catch(() => ({ items: [] })), klyro.config().catch(() => null)])
      return { timeline: t.items, incoming: i.items, sends: f.items, paymaster: c?.paymaster }
    },
    { every: 20_000, keep: true },
  )
  useEffect(() => onMoneyMoved(() => void q.reload()), [q.reload])
  const rows = useMemo(() => (q.data ? historyRows({ ...q.data, people }) : undefined), [q.data, people])
  return { ...q, rows, needsSignIn: !!s && !s.token }
}
