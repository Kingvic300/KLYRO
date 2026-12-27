/**
 * Who you pay: saved contacts, recent recipients and the plain-language quick pay
 * ("send 20 to tolu") used by the command palette. Everything here only fills in the
 * Pay screen; nothing is signed without the review and the passkey.
 */
import { useMemo } from 'react'
import { usePrivate } from '../components/StellarGate'
import { getState, useStore, type State } from './store'
import { bareName, isTypedId } from './ids'
import { identify, NETWORK_NAME } from './identify'
import { ensureSignedIn, isStellarAddress, looksLikePhone, looksLikeUsername, phones, prettyPhone, short, stellar, usernames, type Asset, type StellarAction } from './stellar'

export interface Payee {
  address: string
  name: string
  /** The last payment to this address, when known, for "Pay again". */
  asset?: Asset
  amount?: string
}

/** Saved Stellar contacts first, then recipients kept on this device. */
function known(s: Pick<State, 'contacts' | 'stellarContacts'>) {
  const all = [...s.contacts.filter((c) => c.chain === 'stellar').map((c) => ({ name: c.name, address: c.address })), ...s.stellarContacts.map((c) => ({ name: c.name, address: c.address }))]
  return all.filter((c, i) => all.findIndex((x) => x.address === c.address) === i)
}

/** The saved name for an address, if any. */
export function nameFor(address: string, s: Pick<State, 'contacts' | 'stellarContacts'> = getState()) {
  const c = s.contacts.find((x) => x.chain === 'stellar' && x.address === address)
  return c?.name
}

/** A saved contact by name: exact match first, then a single name that starts with the text. */
export function findContact(text: string): { name: string; address: string } | null {
  const q = text.trim().toLowerCase()
  if (!q) return null
  const list = known(getState()).filter((c) => c.name !== short(c.address))
  const exact = list.find((c) => c.name.toLowerCase() === q)
  if (exact) return exact
  const starts = list.filter((c) => c.name.toLowerCase().startsWith(q) || c.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)))
  return starts.length === 1 ? starts[0] : null
}

/** A transfer on the timeline, read back as the action that was signed. */
const transferOf = (detail: Record<string, unknown> | null) => {
  const a = (detail as { action?: StellarAction } | null)?.action
  return a?.type === 'transfer' ? a : null
}

/** The last five people you paid, newest first: from your account's history, else from this device. */
export function useRecentPayees(limit = 5): Payee[] {
  const tl = usePrivate((a) => stellar.timeline(a, 'transfer'))
  const contacts = useStore((s) => s.contacts)
  const local = useStore((s) => s.stellarContacts)
  return useMemo(() => {
    const s = { contacts, stellarContacts: local }
    const out: Payee[] = []
    const seen = new Set<string>()
    for (const e of tl.data?.items ?? []) {
      const a = transferOf(e.detail)
      if (e.status !== 'confirmed' || !a || seen.has(a.to)) continue
      seen.add(a.to)
      out.push({ address: a.to, name: nameFor(a.to, s) ?? short(a.to), asset: a.asset === 'XLM' || a.asset === 'USDC' ? a.asset : undefined, amount: a.amount })
    }
    // Recipients kept on this device are stored oldest first.
    for (const c of [...local].reverse()) {
      if (seen.has(c.address)) continue
      seen.add(c.address)
      out.push({ address: c.address, name: nameFor(c.address, s) ?? c.name })
    }
    return out.slice(0, limit)
  }, [tl.data, contacts, local, limit])
}

/** Moves an address to the newest end of the recipients kept on this device. */
export function rememberPayee(address: string) {
  const s = getState()
  const kept = s.stellarContacts.find((c) => c.address === address)
  return {
    ...s,
    stellarContacts: [...s.stellarContacts.filter((c) => c.address !== address), kept ?? { id: crypto.randomUUID().slice(0, 8), name: short(address), address }].slice(-20),
  }
}

export interface QuickPay {
  amount: string
  /** 'NGN' means the amount is in naira and is converted on the Pay screen. */
  unit: Asset | 'NGN'
  /** What was typed after "to". */
  who: string
  /** The resolved address, or null when no contact matches. */
  to: string | null
  name: string | null
}

/**
 * Reads "send 20 to tolu", "pay ₦5,000 to Mum", "transfer 3 xlm to G…".
 * Returns null when the text is not a payment.
 */
export function parseQuickPay(text: string): QuickPay | null {
  const m = /^\s*(?:send|pay|transfer|give)\s+(₦|n|\$)?\s*([\d,]+(?:\.\d+)?)\s*(k)?\s*(usdc|xlm|naira|ngn|dollars?|usd)?\s+(?:to\s+)?(.+?)\s*$/i.exec(text)
  if (!m) return null
  const amount = String(Number(m[2].replace(/,/g, '')) * (m[3] ? 1000 : 1))
  if (!(Number(amount) > 0)) return null
  const word = (m[4] ?? '').toLowerCase()
  const unit: QuickPay['unit'] = m[1] === '₦' || m[1]?.toLowerCase() === 'n' || word === 'naira' || word === 'ngn' ? 'NGN' : word === 'xlm' ? 'XLM' : 'USDC'
  const who = m[5].replace(/^to\s+/i, '')
  if (isStellarAddress(who)) return { amount, unit, who, to: who, name: nameFor(who) ?? null }
  // A phone number: Pay finds the Klyro wallet linked to it.
  if (looksLikePhone(who)) return { amount, unit, who, to: who.replace(/[\s()-]/g, ''), name: prettyPhone(who) }
  const c = who.startsWith('@') ? null : findContact(who)
  if (c) return { amount, unit, who, to: c.address, name: c.name }
  // Not a contact: Pay looks it up as a Klyro @username.
  if (looksLikeUsername(who)) {
    const handle = `@${bareName(who)}`
    return { amount, unit, who, to: handle, name: handle }
  }
  return { amount, unit, who, to: null, name: null }
}

/** The Pay screen link that opens with this recipient and amount filled in. */
export function payLink(p: { to: string; amount?: string; unit?: Asset | 'NGN' }) {
  const q = new URLSearchParams({ to: p.to })
  if (p.amount) q.set(p.unit === 'NGN' ? 'ngn' : 'amount', p.amount)
  if (p.unit && p.unit !== 'NGN') q.set('asset', p.unit)
  return `/app/pay?${q}`
}

/**
 * Turns what someone typed into a Klyro wallet: a contact's name, an @username, a phone number
 * linked to a wallet, or an address. Throws a sentence the person can act on.
 */
export async function resolveWho(text: string): Promise<{ address: string; label: string }> {
  const t = text.trim()
  if (!t) throw new Error('Say who to ask.')
  if (isStellarAddress(t)) return { address: t, label: nameFor(t) ?? short(t) }
  if (looksLikePhone(t)) {
    const me = getState().stellar?.address
    if (!me) throw new Error('Your wallet is still being set up.')
    await ensureSignedIn()
    const r = await phones.lookup(me, t).catch(() => null)
    if (!r) throw new Error(`${prettyPhone(t)} is not linked to a Klyro wallet. Send them a payment link instead.`)
    return { address: r.address, label: r.name ? `@${r.name}` : prettyPhone(t) }
  }
  const c = findContact(t)
  if (c && !t.startsWith('@')) return { address: c.address, label: c.name }
  // Only with an @ (@ada, ada@klyro): a plain "ada" that isn't a contact must not land on a stranger called @ada.
  if (isTypedId(t)) {
    const r = await usernames.resolve(t).catch(() => null)
    if (r) return { address: r.address, label: `@${r.name}` }
    throw new Error(`No Klyro wallet is called ${t}.`)
  }
  throw new Error(`No contact, @username or number matches "${t}". For a Klyro ID, type it in full: name@klyro.`)
}

/** What a copied text would pay, as a short label for a "Pay …?" chip, or null when it isn't a payee. */
export function pasteTarget(text: string): string | null {
  const t = text.trim()
  if (!t || t.length > 300) return null
  if (isStellarAddress(t)) return nameFor(t) ?? short(t)
  if (looksLikePhone(t)) return prettyPhone(t)
  if (/^\d{10}$/.test(t.replace(/\s/g, ''))) return `account ${t.replace(/\s/g, '')}`
  if (isTypedId(t)) return t.toLowerCase()
  if (/\/pay\/[A-Za-z0-9_-]+/.test(t) || /^web\+stellar:pay/.test(t)) return 'this payment link'
  const at = identify(t)?.chains ?? []
  if (at.length) return `${at.length === 1 ? `${NETWORK_NAME[at[0]!]} address ` : ''}${short(t)}`
  return null
}
