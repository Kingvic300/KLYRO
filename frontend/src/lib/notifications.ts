/**
 * One inbox for everything worth knowing: money in, requests to pay or that were paid, bills due,
 * the @username running out, security changes and rate alerts. Gathered from what the app already
 * loads; what has been read is remembered on this device.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { FROM_KLYRO, buy, stellar, stellarConfig, short, usernames, StellarError } from './stellar'
import { getState, useStore } from './store'
import { nameFor } from './payees'
import { dueOf } from '../components/HomeCards'
import { alertText, useRateAlerts } from './rateAlerts'

export type NoteKind = 'money' | 'request' | 'bill' | 'username' | 'security' | 'rate'
export interface Note {
  id: string
  kind: NoteKind
  title: string
  body?: string
  at: number
  to: string
  /** Who it is about, for the avatar. */
  seed?: string
}

const DAY = 86_400_000
const SECURITY: Record<string, string> = {
  sign_in: 'Signed in on a new device',
  device: 'Sign-in devices changed',
  webauthn: 'Sign-in devices changed',
  signer_added: 'A sign-in device was added',
  signer_removed: 'A sign-in device was removed',
  lock: 'Wallet lock changed',
  policy: 'Spending limits changed',
  session: 'Spending keys changed',
  recovery_started: 'Recovery started',
  recovery_approved: 'A guardian approved recovery',
  recovery_cancelled: 'Recovery cancelled',
  recovery_completed: 'Recovery completed',
  guardians_changed: 'Guardians changed',
}

/* ---- read state, shared by every bell on the page */
const readKey = (a: string) => `klyro.read.${a}`
const listeners = new Set<() => void>()
let readCache: { address: string; ids: Set<string> } | null = null
function readSet(address: string) {
  if (readCache?.address !== address) {
    let ids: string[] = []
    try {
      ids = JSON.parse(localStorage.getItem(readKey(address)) ?? '[]')
    } catch {
      /* ignore */
    }
    readCache = { address, ids: new Set(ids) }
  }
  return readCache.ids
}
function saveRead(address: string, ids: Set<string>) {
  const list = [...ids].slice(-500)
  readCache = { address, ids: new Set(list) }
  localStorage.setItem(readKey(address), JSON.stringify(list))
  listeners.forEach((l) => l())
}
const useReadVersion = () => {
  const [, bump] = useState(0)
  useEffect(() => {
    const l = () => bump((n) => n + 1)
    listeners.add(l)
    return () => void listeners.delete(l)
  }, [])
}

/* ---- the shared list, loaded once a minute while something shows it */
let notes: Note[] | null = null
const noteListeners = new Set<() => void>()
let loading: Promise<void> | null = null
let loadedAt = 0

async function settle<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p
  } catch (e) {
    if (e instanceof StellarError && e.status === 401) return null
    return null
  }
}

async function gather(address: string) {
  const who = (a: string) => nameFor(a) ?? short(a)
  const paymaster = (await stellarConfig()).paymaster
  const [incoming, asks, requests, timeline, name, buys] = await Promise.all([
    settle(stellar.incoming(address)),
    settle(stellar.asksIncoming(address)),
    settle(stellar.requests(address)),
    settle(stellar.timeline(address)),
    settle(usernames.of(address)),
    settle(buy.list(address)),
  ])
  const out: Note[] = []
  // A token bought with naira lands on another chain: news once Klyro has seen it arrive there.
  for (const o of buys?.items ?? []) {
    if (o.to.chain === 'stellar' || o.stage !== 'COMPLETED') continue
    out.push({ id: `buy:${o.id}`, kind: 'money', title: `Received ${o.expectedOut ? `${+o.expectedOut} ` : ''}${o.to.symbol}`, body: `Bought with naira, in your ${o.to.chainName} wallet`, at: Date.parse(o.createdAt), to: '/app/history?filter=in' })
  }
  for (const i of incoming?.items ?? []) {
    const amount = i.amount.replace(/\.?0+$/, '')
    if (paymaster && i.from === paymaster) {
      out.push({ id: `in:${i.tx}:${i.from}:${i.amount}`, kind: 'money', title: i.why === 'refund' ? `${amount} ${i.asset} refunded` : `Received ${amount} ${i.asset}`, body: i.why === 'refund' ? 'A payment did not go through, so it came back' : i.why ? FROM_KLYRO[i.why] : 'From Klyro', at: Date.parse(i.at), to: '/app/history?filter=in' })
      continue
    }
    const from = nameFor(i.from)
    out.push({ id: `in:${i.tx}:${i.from}:${i.amount}`, kind: 'money', title: `Received ${amount} ${i.asset}`, body: from ? `From ${from}` : 'Added to your balance', at: Date.parse(i.at), to: '/app/history?filter=in', seed: i.from })
  }
  for (const a of asks?.items ?? []) {
    const from = a.fromName ? `@${a.fromName}` : who(a.from)
    out.push({ id: `ask:${a.id}`, kind: 'request', title: `${from} asked you for ${+a.amount} ${a.asset}`, body: a.memo ?? 'Pay or decline it on Home', at: Date.parse(a.createdAt), to: '/app', seed: a.from })
  }
  for (const r of requests?.items ?? []) {
    if (r.status !== 'paid' || !r.paidAt) continue
    const by = r.payer ?? r.paidBy
    out.push({ id: `paid:${r.id}`, kind: 'request', title: `Your request${r.amount ? ` for ${+r.amount} ${r.asset}` : ''} was paid`, body: by ? `By ${who(by)}` : (r.memo ?? undefined), at: Date.parse(r.paidAt), to: '/app/requests', seed: by ?? undefined })
  }
  for (const e of timeline?.items ?? []) {
    const label = SECURITY[e.kind]
    if (!label) continue
    // An ordinary unlock is on the timeline but is no news: only a new device or a refused sign-in is,
    // and the server's title says which.
    if (e.kind === 'sign_in') {
      if (e.title === 'Signed in') continue
      out.push({ id: `sec:${e.id}`, kind: 'security', title: e.title, at: Date.parse(e.at), to: '/app/security' })
      continue
    }
    out.push({ id: `sec:${e.id}`, kind: 'security', title: label, body: e.title === label ? undefined : e.title, at: Date.parse(e.at), to: '/app/security' })
  }
  if (name?.name && name.expiresAt) {
    const left = Math.ceil((Date.parse(name.expiresAt) - Date.now()) / DAY)
    if (left <= 7) {
      const ends = Date.parse(name.expiresAt)
      out.push({
        id: `name:${name.name}:${name.expiresAt}`,
        kind: 'username',
        title: left > 0 ? `${name.name}@klyro runs out in ${left} day${left === 1 ? '' : 's'}` : `${name.name}@klyro has run out`,
        body: left > 0 ? `Renew it for ${+name.priceUsdc} USDC a year` : `Renew within ${Math.max(0, name.graceDays + left)} days to keep it`,
        at: Math.min(Date.now(), ends - 7 * DAY),
        to: '/app/id',
      })
    }
  }
  return out
}

function localNotes(): Note[] {
  const out: Note[] = []
  const now = Date.now()
  for (const b of getState().billers) {
    const d = dueOf(b, now)
    if (d) out.push({ id: `bill:${b.id}:${new Date(d.at).toISOString().slice(0, 10)}`, kind: 'bill', title: `${b.label}: ${d.label.toLowerCase()}`, body: b.productName, at: Math.min(now, d.at), to: '/app/bills' })
  }
  return out
}

function refresh(address: string, force = false) {
  if (loading || (!force && notes && Date.now() - loadedAt < 60_000)) return loading ?? Promise.resolve()
  loading = gather(address)
    .then((n) => {
      notes = n
      loadedAt = Date.now()
      noteListeners.forEach((l) => l())
    })
    .finally(() => (loading = null))
  return loading
}

/** The inbox, newest first, with what is unread. */
export function useNotifications() {
  const address = useStore((s) => s.stellar?.address)
  const billers = useStore((s) => s.billers)
  const alerts = useRateAlerts()
  useReadVersion()
  const remote = useSyncExternalStore(
    (l) => (noteListeners.add(l), () => noteListeners.delete(l)),
    () => notes,
  )
  useEffect(() => {
    if (!address) return
    refresh(address)
    const t = setInterval(() => !document.hidden && refresh(address, true), 60_000)
    return () => clearInterval(t)
  }, [address])

  const rate: Note[] = alerts.filter((a) => a.firedAt).map((a) => ({ id: `rate:${a.id}`, kind: 'rate', title: alertText(a), body: 'Your rate alert', at: a.firedAt!, to: '/app/rates' }))
  // Recompute bills when they change; cheap.
  void billers
  const items = [...(remote ?? []), ...localNotes(), ...rate].filter((n) => Number.isFinite(n.at)).sort((a, b) => b.at - a.at).slice(0, 60)
  const read = address ? readSet(address) : new Set<string>()
  // Anything older than 14 days counts as read, so a first visit is not a wall of dots.
  const isUnread = (n: Note) => !read.has(n.id) && Date.now() - n.at < 14 * DAY
  const unread = items.filter(isUnread).length

  const markRead = useCallback(
    (ids: string[]) => {
      if (!address) return
      const s = new Set(readSet(address))
      ids.forEach((i) => s.add(i))
      saveRead(address, s)
    },
    [address],
  )
  return { items, loaded: remote !== null, unread, isUnread, markRead, reload: () => (address ? refresh(address, true) : Promise.resolve()) }
}
