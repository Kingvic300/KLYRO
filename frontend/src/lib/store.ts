/** State kept on this device (localStorage): the account, contacts, theme, locks and settings. useStore reads it, setState writes it. */
import type { SavedBank } from './banks'
import { useSyncExternalStore } from 'react'
import type { PasskeyRecord } from './passkey'

export interface Account {
  passkey: PasskeyRecord
  /** Other signers on this account, e.g. a browser key kept after adding a hardware passkey. */
  signers?: PasskeyRecord[]
  address: string
  bump: number
  vault: string
}

export interface Guardian {
  id: string
  label: string
  address: string
  addedAt: number
}

export interface Recovery {
  startedAt: number
  approvals: string[] // guardian ids
  reason: string
}

export interface SessionKey {
  id: string
  label: string
  publicKey: string
  limit: number
  spent: number
  expiresAt: number
  programs: string[]
  createdAt: number
  revokedAt?: number
  /** Removed as soon as the session is revoked or expires. */
  secretKey?: string
}

export interface Activity {
  id: string
  kind: 'create' | 'transfer' | 'guardian' | 'recovery' | 'session' | 'sponsor' | 'policy' | 'airdrop'
  title: string
  detail?: string
  at: number
  status: 'signed' | 'confirmed' | 'queued' | 'failed'
  ref?: string
  /** USDC value at signing time, for daily-limit accounting. */
  usd?: number
  /** Solana transaction signature once relayed. */
  signature?: string
}

export interface Contact {
  id: string
  name: string
  /** Missing on contacts saved before contacts were multi-chain: those are Solana. */
  chain?: import('./stellar').ChainId
  address: string
  addedAt: number
}

export interface State {
  account: Account | null
  registry: Record<string, Account> // passkeys created on this device, by credential id
  guardians: Guardian[]
  threshold: number
  timelockHours: number
  recovery: Recovery | null
  sessions: SessionKey[]
  sponsor: { enabled: boolean; maxFeeLamports: number; dailyTxCap: number }
  policy: { dailyLimit: number; perTxLimit: number; allowUnknownRecipients: boolean }
  activity: Activity[]
  contacts: Contact[]
  email: { address: string; verified: boolean; guardian?: string } | null
  /** The naira provider has this account's customer record and a verified NIN. */
  nairaVerified: boolean
  /** The open naira order per direction, so a refresh picks it back up. Cleared once it settles. */
  nairaOrders: { onramp?: PendingNgnOrder; offramp?: PendingNgnOrder }
  locked: boolean
  autoLockMinutes: number
  hideBalance: boolean
  /** When the current sign-in started; the wallet locks sessionMinutes later. */
  unlockedAt?: number
  sessionMinutes: number
  /** The Klyro account on Stellar for this wallet's passkey. */
  stellar: { address: string; createdAt: number } | null
  /** Watch-only addresses on other chains, for unified balances. */
  watchWallets: { id: string; chain: import('./stellar').ChainId | 'evm'; address: string; label: string }[]
  /** CoinGecko ids the user follows without holding them. */
  watchlist: string[]
  /** Average entry price in USD per asset symbol, for unrealized P&L. */
  costBasis: Record<string, number>
  /** A monthly spending budget in US dollars, kept on this device only. Null: none set. */
  monthlyBudgetUsd: number | null
  /** Daily net-worth snapshots (USD), one per UTC day, newest last. */
  netWorth: { day: string; usd: number }[]
  /** A passkey made only for Stellar (a wallet created inside another app through Klyro Connect). */
  stellarPasskey?: PasskeyRecord
  /** Saved recipients on Stellar, for one-tap payments. */
  stellarContacts: { id: string; name: string; address: string }[]
  /** Claim links made on this device. The secret is kept so the link can be shared again. */
  claimLinks: ClaimLink[]
  /** The unit last used to type a payment amount. */
  amountUnit: 'asset' | 'NGN'
  /** Bills split on this device: one payment request per person. */
  splits: Split[]
  /** Saved bills to pay again in one tap. */
  billers: Biller[]
  savedBanks: SavedBank[]
}

export interface Biller {
  id: string
  /** What the person calls it: "Mum's MTN", "Home meter". */
  label: string
  category: 'airtime' | 'data' | 'electricity' | 'tv'
  productId: string
  productName: string
  provider: string
  customerId: string
  /** Naira for open amounts (airtime, electricity); fixed plans carry their own price. */
  amountNgn: number
  /** Remind on this day of the month (airtime, data, electricity), or when a TV plan runs out. */
  remindDay: number | null
  lastPaidAt: number | null
}

export interface Split {
  id: string
  title: string
  asset: 'USDC' | 'XLM'
  total: string
  createdAt: number
  /** asked: sent to their Klyro app as well as by link. */
  parts: { name: string; amount: string; requestId: string; asked?: boolean }[]
}

export interface ClaimLink {
  /** The session key's public key (G…), also the link's id. */
  key: string
  secret: string
  asset: string
  amount: string
  note?: string
  /** On Sui: `key` is the link key's address, `secret` its base64 key, and it never expires (expiresAt 0). */
  chain?: 'sui' | 'evm'
  /** On an EVM network: its name, such as Base. `key` is the link key's address and `secret` its base64 key. */
  network?: string
  createdAt: number
  /** Unix seconds, as the contract stores it. */
  expiresAt: number
  cancelled?: boolean
}

export interface PendingNgnOrder {
  orderRef: string
  amountUsdc: string
  amountNgnKobo: string
  payIn?: Record<string, string>
  bank?: string
  createdAt: number
}

const KEY = 'klyro.v1'

const initial: State = {
  account: null,
  registry: {},
  guardians: [],
  threshold: 2,
  timelockHours: 48,
  recovery: null,
  sessions: [],
  sponsor: { enabled: true, maxFeeLamports: 50_000, dailyTxCap: 25 },
  policy: { dailyLimit: 500, perTxLimit: 200, allowUnknownRecipients: true }, // USDC
  activity: [],
  contacts: [],
  email: null,
  nairaVerified: false,
  nairaOrders: {},
  locked: false,
  autoLockMinutes: 10,
  hideBalance: false,
  sessionMinutes: 60,
  stellar: null,
  watchWallets: [],
  watchlist: ['stellar', 'usd-coin', 'bitcoin'],
  costBasis: {},
  monthlyBudgetUsd: null,
  netWorth: [],
  stellarContacts: [],
  claimLinks: [],
  amountUnit: 'NGN',
  splits: [],
  billers: [],
  savedBanks: [],
}

const SESSION_FLAG = 'klyro.session'
/** sessionStorage is cleared when the browser (or tab) closes. */
const sessionAlive = () => {
  try {
    return sessionStorage.getItem(SESSION_FLAG) === '1'
  } catch {
    return false
  }
}
export const sessionExpired = (s: Pick<State, 'unlockedAt' | 'sessionMinutes'>) => !s.unlockedAt || Date.now() - s.unlockedAt > s.sessionMinutes * 60_000

function load(): State {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return initial
    const saved = JSON.parse(raw)
    // Older saves kept limits in SOL; limits are USDC now.
    if (saved.policy && ('perTx' + 'LimitSol') in saved.policy) saved.policy = initial.policy
    if (Array.isArray(saved.sessions))
      saved.sessions = saved.sessions.map((x: Record<string, unknown>) => (('limit' + 'Sol') in x ? { ...x, limit: x['limit' + 'Sol'], spent: x['spent' + 'Sol'] ?? 0 } : x))
    // Never keep a private key for a session that can no longer sign.
    if (Array.isArray(saved.sessions))
      saved.sessions = saved.sessions.map((x: SessionKey) => (x.revokedAt || x.expiresAt <= Date.now() ? { ...x, secretKey: undefined } : x))
    const merged: State = { ...initial, ...saved }
    // A saved null (an older version, or a cleared field) must not replace a default: screens read these as objects.
    for (const k of Object.keys(initial) as (keyof State)[]) if (merged[k] == null && initial[k] != null) (merged as unknown as Record<string, unknown>)[k] = initial[k]
    // A new browser session, or an expired sign-in, always starts locked.
    if (merged.account && (!sessionAlive() || sessionExpired(merged))) merged.locked = true
    return merged
  } catch {
    return initial
  }
}

let state = load()
const listeners = new Set<() => void>()

export function setState(fn: (s: State) => State) {
  state = fn(state)
  localStorage.setItem(KEY, JSON.stringify(state))
  listeners.forEach((l) => l())
}

export const getState = () => state

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => select(state),
    () => select(state), // rendering the public pages' text at build time (prerender.tsx)
  )
}

export const uid = () => crypto.randomUUID().slice(0, 8)

export function log(a: Omit<Activity, 'id' | 'at'>) {
  setState((s) => ({ ...s, activity: [{ ...a, id: uid(), at: Date.now() }, ...s.activity].slice(0, 60) }))
}

/** The Stellar server sign-in (lib/stellar.ts keeps it); dropped when the wallet is locked by hand or signed out. */
const STELLAR_TOKEN = 'klyro.stellarToken'

export function signOut() {
  import('./backend').then((b) => b.signOutServer()).catch(() => {})
  try {
    sessionStorage.removeItem(SESSION_FLAG)
    localStorage.removeItem(STELLAR_TOKEN)
    localStorage.removeItem('klyro.chainBalances')
  } catch {
    /* ignore */
  }
  setState((s) => ({ ...s, account: null, locked: false, unlockedAt: undefined }))
}

/** Why the wallet locked, for this tab only: an automatic lock may be reopened with the unlock PIN. */
const AUTO_LOCKED = 'klyro.autoLocked'
export const wasAutoLocked = () => {
  try {
    return sessionStorage.getItem(AUTO_LOCKED) === '1'
  } catch {
    return false
  }
}
/** Locks the wallet. `reason` 'auto' (inactivity, sign-in timer) allows the unlock PIN; anything else needs the passkey. */
export function lock(reason?: unknown) {
  try {
    sessionStorage.removeItem(SESSION_FLAG)
    sessionStorage.setItem(AUTO_LOCKED, reason === 'auto' ? '1' : '0')
    // An automatic lock keeps the server sign-in, so the unlock PIN reopens everything; locking by hand ends it.
    if (reason !== 'auto') localStorage.removeItem(STELLAR_TOKEN)
  } catch {
    /* ignore */
  }
  setState((s) => (s.account ? { ...s, locked: true, unlockedAt: undefined } : s))
}

/** Call after any successful passkey or PIN check that opens the wallet. */
export function markUnlocked() {
  try {
    sessionStorage.setItem(SESSION_FLAG, '1')
    sessionStorage.removeItem(AUTO_LOCKED)
  } catch {
    /* ignore */
  }
  setState((s) => ({ ...s, locked: false, unlockedAt: Date.now() }))
}

export function resetDevice() {
  localStorage.removeItem(KEY)
  localStorage.removeItem('klyro.chainBalances')
  localStorage.removeItem('klyro.recentBanks')
  state = initial
  listeners.forEach((l) => l())
}
