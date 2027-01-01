/**
 * Klyro on Stellar, from the browser. The browser only ever talks to the Klyro server
 * (/v1/stellar and /v1/market): the server simulates, explains and risk-checks every action,
 * the passkey signs the exact authorization payload, and the server submits it to the
 * account contract, which checks the signature and its own rules again.
 */
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { getStarkKey, grindKey, sign as starkSign } from '@scure/starknet'
import { API_URL } from './api'
import { evmFromInj } from './injective'
import { setUserGas } from './max'
import { isStellarAddress, strkey, strkeyDecode } from './strkey'
import { fromB64, fromB64url, toB64url } from './bytes'
import { capabilities, discoverAssertion, signChallenge, type PasskeyRecord, type PrfAsk } from './passkey'
import { alsoMakeWallets } from './autoAsk'
import { getState, markUnlocked, setState, type Account } from './store'
import { deriveSmartAccount, deriveVault } from './solana'
import { loginChallenge } from '@klyro/sdk/login'

const TOKEN_KEY = 'klyro.stellarToken'
const TOKEN_TTL_MS = 30 * 24 * 3600_000 - 5 * 60_000 // the server keeps it 30 days from the last use; stop a little early

/**
 * The server sign-in (30 days from the last use), kept with the wallet on this device rather than in the tab:
 * iOS drops a tab's storage whenever it reclaims memory, which asked for the passkey again.
 * Locking the wallet yourself or signing out clears it (store.ts).
 */
function readToken(): string | null {
  try {
    let raw = localStorage.getItem(TOKEN_KEY)
    if (!raw) {
      // A sign-in from before the token moved out of the tab: carry it over (the server still decides).
      const old = sessionStorage.getItem(TOKEN_KEY)
      if (!old) return null
      sessionStorage.removeItem(TOKEN_KEY)
      raw = JSON.stringify({ token: old, exp: Date.now() + TOKEN_TTL_MS, address: getState().stellar?.address ?? null })
      localStorage.setItem(TOKEN_KEY, raw)
    }
    const t = JSON.parse(raw) as { token: string; exp: number; address?: string | null }
    const mine = getState().stellar?.address ?? null
    if (Date.now() > t.exp || (t.address && mine && t.address !== mine)) {
      localStorage.removeItem(TOKEN_KEY)
      return null
    }
    return t.token
  } catch {
    return null
  }
}
const signInSubs = new Set<() => void>()
function writeToken(token: string, address?: string | null) {
  try {
    localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, exp: Date.now() + TOKEN_TTL_MS, address: address ?? getState().stellar?.address ?? null }))
  } catch {
    /* storage blocked: private routes will ask again */
  }
  signInSubs.forEach((f) => f())
}
/** The server extends a sign-in each time it is used: keep this copy in step. */
function slideToken() {
  try {
    const raw = localStorage.getItem(TOKEN_KEY)
    if (raw) localStorage.setItem(TOKEN_KEY, JSON.stringify({ ...JSON.parse(raw), exp: Date.now() + TOKEN_TTL_MS }))
  } catch {
    /* storage blocked: nothing to extend */
  }
}
const clearToken = () => {
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* ignore */
  }
}
/** The server sign-in's bearer token, if this device has a live one. */
export const stellarToken = readToken
/** Runs `f` whenever this device signs in to the server, so every screen waiting on it reloads. */
export function onSignedIn(f: () => void) {
  signInSubs.add(f)
  return () => void signInSubs.delete(f)
}

export class StellarError extends Error {
  code: string
  status: number
  /** With `below_minimum`: the naira that would be enough. */
  minNgn?: number
  constructor(message: string, code: string, status: number, minNgn?: number) {
    super(message)
    this.code = code
    this.status = status
    this.minNgn = minNgn
  }
}

/**
 * A random id for this browser, kept across sign-ins. The server remembers which ids signed in to a
 * wallet, so it flags (and emails about) a sign-in only from a browser it has not seen before.
 */
function deviceId(): string | undefined {
  try {
    let id = localStorage.getItem('klyro.device')
    if (!id) {
      id = crypto.randomUUID()
      localStorage.setItem('klyro.device', id)
    }
    return id
  } catch {
    return undefined
  }
}

/** Waits between retries while the server restarts: about 20 seconds in all. */
const RETRY_MS = [500, 1000, 2000, 3000, 5000, 8000]

/** A 2xx body: nothing at all is allowed, half of one is not. */
const parseAnswer = (text: string) => (text ? JSON.parse(text) : {})

export async function call<T>(method: string, path: string, body?: unknown, auth = false): Promise<T> {
  if (!API_URL) throw new StellarError('This deployment has no Klyro server configured.', 'not_configured', 503)
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (auth) {
    const t = readToken()
    if (t) headers.authorization = `Bearer ${t}`
  }
  // A deploy restarts the server for a few seconds. Ride through it instead of telling people the
  // server is unreachable: GETs retry on any network error or 502/503/504; other methods only on
  // 502/503 from the proxy, which means the request never reached the server.
  const safe = method === 'GET'
  let res: Response | null = null
  let data: any
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= RETRY_MS.length
    try {
      res = await fetch(API_URL.replace(/\/$/, '') + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000) })
      // A chain staff paused, or a route that is shut, answers 503 too, but deliberately: say so at once instead of retrying.
      const no = res.status === 503 ? await res.clone().json().catch(() => null) : null
      const paused = no?.code === 'chain_paused' || no?.retry === false
      const busy = !paused && (res.status === 502 || res.status === 503 || (safe && res.status === 504))
      // An answer cut off half way is a lost connection, not an empty answer.
      data = res.ok ? parseAnswer(await res.text()) : await res.json().catch(() => ({}))
      if (!busy || last) break
    } catch {
      if (!safe || last) throw new StellarError('Could not reach the Klyro server.', 'unreachable', 502)
    }
    await new Promise((r) => setTimeout(r, RETRY_MS[attempt]))
  }
  if (res.status === 401 && auth) clearToken()
  else if (res.ok && auth) slideToken()
  if (!res.ok) throw new StellarError(data.error ?? `Request failed (${res.status})`, data.code ?? 'error', res.status, typeof data.minNgn === 'number' ? data.minNgn : undefined)
  return data as T
}

/* ---------------------------------------------------------------- types */

export interface StellarConfig {
  enabled: boolean
  network?: 'testnet' | 'mainnet'
  usdcIssuer?: string
  factory?: string
  tokens?: { symbol: string; name: string; contract: string; decimals: number }[]
  explorer?: string
  latestWasm?: string | null
  sponsoredPerDay?: number
  /** Klyro's paymaster: forwards naira purchases (and refunds), so it is never a person. */
  paymaster?: string
}
export interface Device {
  publicKey: string
  label: string
  credentialId: string | null
  addedAt: string | null
  lastUsedAt: string | null
}
export interface AccountState {
  address: string
  exists: boolean
  passkeys: string[]
  devices: Device[]
  limits: Record<string, { contract: string; perTx: string; daily: string; spentToday: string }>
  allowlistOn: boolean
  allowlist: string[]
  lock: { by: string; at: number; byGuardian: boolean } | null
  recoveryConfig: { guardians: string[]; threshold: number; timelockSecs: number } | null
  recovery: { newKey: string; approvals: string[]; executableAt: number } | null
  pendingUpgrade?: { wasmHash: string; at: number } | null
  balances: Record<string, string>
  wasmHash: string | null
  /** USDC in fees owed from before fees were taken on the spot: the next payment settles them. */
  feesOwed?: string
}
export type RiskLevel = 'info' | 'warn' | 'block'
export interface Risk {
  level: RiskLevel
  code: string
  title: string
  explain: string
}
export interface Preview {
  kind: string
  title: string
  summary: string
  network: string
  effects: { asset: string; delta: string; counterparty: string }[]
  /** Names for addresses (Klyro cash-out, Klyro bridge) instead of the raw address. */
  names?: Record<string, string>
  /** A cash-out: the naira and the bank account it goes to. */
  cashout?: { amountNgn: string; bankName: string; accountLast4: string; accountName: string } | null
  risks: Risk[]
  feePaidBy: 'Klyro' | 'you'
  /** The USDC the user pays in this transaction. `owed`: the part that settles earlier fees. */
  fee: { asset: string; amount: string; owed?: string | null } | null
  /** Klyro's swap fee, in the swap's input token, taken in the same transaction. */
  swapFee?: { asset: string; amount: string; bps: number } | null
  /** Paying an app's request: Klyro's fee, taken from the payment (the app receives the rest). */
  appFee?: { asset: string; amount: string; app: string } | null
  /** Klyro's fee taken from what a verified merchant receives. */
  merchantFee?: { asset: string; amount: string; merchant: string; transfer: string } | null
  /** The network fee of a wallet PIN payment or a settings change: owed, paid with the next payment approved on the phone. */
  feeLater?: { asset: string; amount: string } | null
  sponsored?: { used: number; perDay: number }
}
export interface Prepared {
  id: string | null
  payload: string | null
  preview: Preview
  blocked: boolean
  /** Stellar: the authorization entry and its expiry, so this device can check the payload before signing. */
  entry?: string | null
  validUntil?: number
  /** What this device asked for (set here, never taken from the server's answer). */
  request?: { account: string; action: StellarAction }
  /** Starknet: the account, calls, nonce and expiry the payload hashes, checked here before signing. */
  account?: string
  calls?: { to: string; selector: string; calldata: string[] }[]
  nonce?: string
  expiresAt?: number
}
export interface Sent {
  hash: string
  ledger: number
  feeStroops: string
  explorer: string
  /** A payment to Klyro for a cash-out, bridge or new account: whether Klyro could carry it out. */
  outcome?: { kind: 'cashout' | 'bridge' | 'activation' | 'cross_chain' | 'gnot'; status: string; ok: boolean; error: string | null } | null
}
export interface TimelineItem {
  id: string
  kind: string
  title: string
  detail: Record<string, unknown> | null
  tx: string | null
  status: 'pending' | 'confirmed' | 'failed'
  at: string
  explorer: string | null
}
export type Asset = 'XLM' | 'USDC'
/** auto: Klyro pays until the daily allowance is used, then transfers pay in USDC. */
export type FeeMode = 'auto' | 'sponsored' | 'usdc' | 'later'
export type StellarAction =
  | { type: 'transfer'; asset: Asset | string; to: string; amount: string; memo?: string }
  | { type: 'swap'; from: Asset; to: Asset; amount: string; minOut: string; deadline: number }
  | { type: 'batch'; transfers: { asset: Asset | string; to: string; amount: string }[] }
  | { type: 'set_limit'; asset: Asset | 'STRK' | 'ETH'; perTx: string; daily: string }
  | { type: 'remove_limit'; asset: Asset | 'STRK' | 'ETH' }
  | { type: 'set_allowlist'; on: boolean }
  | { type: 'allow'; address: string; label?: string }
  | { type: 'disallow'; address: string }
  | { type: 'lock' }
  | { type: 'unlock' }
  | { type: 'add_passkey'; publicKey: string; credentialId?: string; label: string }
  | { type: 'remove_passkey'; publicKey: string }
  | { type: 'create_session'; sessionKey: string; asset: Asset; limit: string; expiresAt: number; recipient?: string | null; label?: string }
  | { type: 'revoke_session'; sessionKey: string }
  | { type: 'set_recovery'; guardians: string[]; threshold: number; timelockSecs: number }
  | { type: 'cancel_recovery' }
  | { type: 'guardian_approve'; ward: string; newKey: string }
  | { type: 'swap'; from: string; to: string; amount: string; minOut: string; quoteId: string }
  | { type: 'upgrade'; wasmHash: string }
  | { type: 'propose_upgrade'; wasmHash: string }
  | { type: 'cancel_upgrade' }
  | { type: 'approve'; asset: Asset | string; spender: string; amount: string }

export interface PayRequest {
  id: string
  network: string
  to: string
  asset: Asset
  amount: string | null
  memo: string | null
  status: 'open' | 'pending' | 'paid' | 'failed' | 'expired' | 'refunded' | 'declined' | 'cancelled'
  /** In your own list: still open, so you can call it off. */
  cancellable?: boolean
  paidTx: string | null
  paidBy?: string | null
  payer?: string | null
  /** A Connect app's request: who pays Klyro's fee ('payer': added on top of the amount). */
  appFee?: { paidBy: 'merchant' | 'payer'; bps: number } | null
  createdAt: string
  expiresAt?: string
  paidAt: string | null
}
export interface IncomingAsk {
  id: string
  from: string
  fromName: string | null
  asset: Asset
  amount: string
  memo: string | null
  createdAt: string
  expiresAt: string
}
export type MonthKind = 'people' | 'airtime' | 'bills' | 'cashout' | 'other'
export interface MonthSummary {
  month: string
  inUsd: number
  inCount: number
  outUsd: number
  out: Record<MonthKind, { usd: number; count: number }>
}
export interface GiveawayInput {
  asset: 'USDC' | 'XLM'
  share: string
  shares: number
  note?: string
  sessionSecret: string
}
export interface GiveawayItem {
  id: string
  asset: 'USDC' | 'XLM'
  share: string
  shares: number
  claimed: number
  total: string
  note: string | null
  sessionKey: string
  state: 'open' | 'claimed' | 'expired' | 'cancelled'
  endsAt: string
  at: string
}
export type AutomationInput = { kind: 'split_incoming'; percent: number } | { kind: 'sweep_above'; keep: string } | { kind: 'price_trigger'; priceOp: 'above' | 'below'; priceUsd: number; amount: string }
export interface AutomationRule {
  id: string
  kind: AutomationInput['kind']
  asset: Asset
  to: string
  label: string | null
  percent: number | null
  keep: string | null
  priceOp: 'above' | 'below' | null
  priceUsd: number | null
  amount: string | null
  sessionKey: string
  summary: string
  active: boolean
  runs: number
  lastTx: string | null
  lastError: string | null
  endsAt: string
  createdAt: string
}
export interface AutomationRun {
  ruleId: string
  amount: string
  status: 'sending' | 'sent' | 'failed'
  tx: string | null
  error: string | null
  at: string
}
/** One payment received and how it was shared out. */
export interface PaydayPayment {
  tx: string
  amount: string
  at: string
  from: string | null
  fromName: string | null
  source: { symbol: string; network: string } | null
  parts: { ruleId: string; name: string | null; to: string; percent: number; amount: string; status: AutomationRun['status']; tx: string | null; error: string | null }[]
  bank: string
  keep: string
}
export interface Payday {
  bank: { percent: number; since: string } | null
  people: AutomationRule[]
  /** USDC set aside for the bank and not cashed out yet. */
  ready: string
  arriving: { id: string; symbol: string; network: string; expected: string; status: string; at: string }[]
  payments: PaydayPayment[]
}
export interface Recurring {
  id: string
  to: string
  asset: Asset
  amount: string
  everySecs: number
  nextAt: string
  endsAt: string
  sessionKey: string
  label: string | null
  active: boolean
  runs: number
  lastTx: string | null
  lastError: string | null
}
export interface Insights {
  weekUsd: number
  monthUsd: number
  previousWeekUsd: number
  weeks: { start: string; usd: number; count: number }[]
  byAsset: Record<string, { amount: number; usd: number }>
  topRecipients: { address: string; usd: number; count: number }[]
  sentences: string[]
  prices: Record<string, number>
}

/** A year of the account in one summary: dollars, XLM at today's price. */
/** Public figures for /transparency. Totals only. */
export interface Transparency {
  at: string
  network: string
  explorer: string
  factory: string
  accountWasm: string | null
  usdcIssuer: string
  paymaster: { address: string; xlm: string | null; usdc: string | null; checkedAt: string | null }
  rent: { name: string; daysLeft: number | null }[]
  wallets: { total: number; last30d: number }
  payments30d: { confirmed: number; failed: number }
  naira30d: { buys: { delivered: number; refunded: number; failed: number; open: number }; cashouts: { paid: number; refunded: number; failed: number; open: number } }
  paused: { chain: string; network: string; reason: string | null; since: string }[]
}

export interface Wrapped {
  year: number
  sentUsd: number
  sentCount: number
  receivedUsd: number
  receivedCount: number
  swaps: number
  people: number
  topRecipients: { address: string; usd: number; count: number }[]
  topSender: { address: string; usd: number; count: number } | null
  /** Up to five, largest first. Missing from servers older than this field. */
  topSenders?: { address: string; usd: number; count: number }[]
  busiestMonth: { month: number; count: number } | null
  biggest: { usd: number; asset: string; amount: string; at: string } | null
  firstAt: string | null
  months: { inUsd: number; outUsd: number; count: number }[]
  xlmUsd: number
}

/* ---------------------------------------------------------------- API */

let config: Promise<StellarConfig> | null = null
export const stellarConfig = () =>
  (config ??= call<StellarConfig>('GET', '/v1/stellar/config').catch((): StellarConfig => {
    config = null // try again next time instead of remembering an outage
    return { enabled: false }
  }))

export interface SupportThread {
  id: string
  subject: string
  status: 'open' | 'closed'
  lastFrom: 'user' | 'staff'
  updatedAt: string
}
export interface SupportMessage {
  id: string
  fromStaff: boolean
  author: string
  body: string
  at: string
}

export const stellar = {
  health: () => call<{ ok: boolean; latencyMs: number; ledger: number | null; status: string; network: string }>('GET', '/v1/stellar/health'),
  transparency: () => call<Transparency>('GET', '/v1/stellar/transparency'),
  state: (address: string) => call<AccountState>('GET', `/v1/stellar/accounts/${address}/state`),
  lookup: (publicKey: string) => call<{ address: string; exists: boolean; deployed: boolean }>('GET', `/v1/stellar/accounts/lookup?publicKey=${encodeURIComponent(publicKey)}`),
  create: (publicKey: string, credentialId: string, label: string, ref?: string, app?: string) => call<{ address: string; tx: string | null; explorer: string | null; deployed: boolean }>('POST', '/v1/stellar/accounts', { publicKey, credentialId, label, device: deviceId(), ...(ref ? { ref } : {}), ...(app ? { app } : {}) }),
  /** People who created a wallet from this wallet's invite link. */
  referrals: (address: string) => call<{ count: number; items: { name: string | null; joinedAt: string }[] }>('GET', `/v1/stellar/accounts/${address}/referrals`, undefined, true),
  /** `appFeeFrom: 'balance'`: no Klyro fee is split off an app's payment (keeps it one transfer, for a wallet PIN). */
  prepare: (account: string, action: StellarAction, requestId?: string, feeMode: FeeMode = 'auto', appFeeFrom: 'payment' | 'balance' = 'payment') =>
    call<Prepared>('POST', '/v1/stellar/prepare', { account, action, requestId, feeMode, appFeeFrom }).then((p) => ({ ...p, request: { account, action } })),
  submit: (id: string, publicKey: string, assertion: Record<string, string>) => call<Sent>('POST', '/v1/stellar/submit', { id, publicKey, assertion }),
  /** Sends from this wallet's own accounts on Base, Monad, Ethereum and Sui. */
  sends: (address: string) => call<{ items: FarSend[] }>('GET', `/v1/stellar/accounts/${address}/sends`, undefined, true),
  timeline: (address: string, kind?: string) => call<{ items: TimelineItem[] }>('GET', `/v1/stellar/accounts/${address}/timeline?limit=100${kind ? `&kind=${kind}` : ''}`, undefined, true),
  incoming: (address: string) => call<{ items: Incoming[] }>('GET', `/v1/stellar/accounts/${address}/incoming`),
  insights: (address: string) => call<Insights>('GET', `/v1/stellar/accounts/${address}/insights`, undefined, true),
  /** A year of the account in one summary (Klyro Wrapped). */
  wrapped: (address: string, year: number) => call<Wrapped>('GET', `/v1/stellar/accounts/${address}/wrapped?year=${year}`, undefined, true),
  search: (address: string, q: string) =>
    call<{ filter: Record<string, unknown>; items: { id: string; kind: string; title: string; tx: string | null; status: string; at: string; usd: number }[]; totalUsd: number }>(
      'GET',
      `/v1/stellar/accounts/${address}/search?q=${encodeURIComponent(q)}`,
      undefined,
      true,
    ),
  createRequest: (body: { to: string; asset: Asset; amount?: string; memo?: string }) => call<{ id: string; url: string }>('POST', '/v1/stellar/pay/requests', body),
  request: (id: string) => call<PayRequest>('GET', `/v1/stellar/pay/requests/${encodeURIComponent(id)}`),
  requests: (to: string) => call<{ items: PayRequest[] }>('GET', `/v1/stellar/pay/requests?to=${to}`),
  cancelRequest: (address: string, id: string) => call<{ ok: true }>('POST', `/v1/stellar/accounts/${address}/requests/${encodeURIComponent(id)}/cancel`, {}, true),
  /** Ask another Klyro wallet for money: it shows up in their app. */
  ask: (address: string, body: { payer: string; asset: Asset; amount: string; memo?: string }) => call<{ id: string; url: string }>('POST', `/v1/stellar/accounts/${address}/asks`, body, true),
  asksIncoming: (address: string) => call<{ items: IncomingAsk[] }>('GET', `/v1/stellar/accounts/${address}/asks/incoming`, undefined, true),
  declineAsk: (address: string, id: string) => call<{ ok: true }>('POST', `/v1/stellar/accounts/${address}/asks/${encodeURIComponent(id)}/decline`, {}, true),
  /** Disputes: say a transaction went wrong. Some are answered at once (already sent back or refunded). */
  /** Support: messages between this wallet and the Klyro team. */
  support: (address: string) => call<{ items: SupportThread[] }>('GET', `/v1/stellar/accounts/${address}/support`, undefined, true),
  supportThread: (address: string, id: string) => call<{ thread: SupportThread; messages: SupportMessage[] }>('GET', `/v1/stellar/accounts/${address}/support/${id}`, undefined, true),
  supportOpen: (address: string, subject: string, message: string) => call<{ thread: SupportThread; messages: SupportMessage[] }>('POST', `/v1/stellar/accounts/${address}/support`, { subject, message }, true),
  supportWrite: (address: string, id: string, message: string) => call<{ thread: SupportThread; messages: SupportMessage[] }>('POST', `/v1/stellar/accounts/${address}/support/${id}/messages`, { message }, true),
  disputes: (address: string) => call<{ items: Dispute[] }>('GET', `/v1/stellar/accounts/${address}/disputes`, undefined, true),
  dispute: (address: string, body: { txHash: string; reason: DisputeReason; details?: string }) => call<{ dispute: Dispute }>('POST', `/v1/stellar/accounts/${address}/disputes`, body, true),
  month: (address: string, month?: string) => call<MonthSummary>('GET', `/v1/stellar/accounts/${address}/month${month ? `?month=${month}` : ''}`, undefined, true),
  receipt: (hash: string) =>
    call<{ hash: string; network: string; from: string; title: string; payments: { asset: string; delta: string; counterparty: string }[]; status: string; at: string; feePaidBy: string; appFee?: { asset: string; amount: string; app: string } | null; /** What the person gets, when it went on to another network. */ arrives?: Arrives | null; /** The coin it was paid with, when that was on another network. */ paidWith?: { amount: string; asset: string; network: string } | null; explorer: string }>('GET', hash.startsWith('0x') ? `/v1/starknet/receipts/${hash}` : `/v1/stellar/receipts/${hash}`),
  recurring: (address: string) => call<{ items: Recurring[] }>('GET', `/v1/stellar/accounts/${address}/recurring`, undefined, true),
  automations: (address: string) => call<{ items: AutomationRule[]; runs: AutomationRun[] }>('GET', `/v1/stellar/accounts/${address}/automations`, undefined, true),
  createAutomation: (address: string, body: AutomationInput & { to: string; asset: Asset; label?: string; sessionSecret: string }) =>
    call<{ rule: AutomationRule }>('POST', `/v1/stellar/accounts/${address}/automations`, body, true),
  payday: (address: string) => call<Payday>('GET', `/v1/stellar/accounts/${address}/payday`, undefined, true),
  /** 0 sets nothing aside. */
  setPayday: (address: string, bankPercent: number) => call<{ ok: true }>('PUT', `/v1/stellar/accounts/${address}/payday`, { bankPercent }, true),
  cancelPayday: (address: string) => call<{ ok: true; stopped: number }>('DELETE', `/v1/stellar/accounts/${address}/payday`, undefined, true),
  stopAutomation: (address: string, id: string) => call<{ ok: true; sessionKey: string }>('DELETE', `/v1/stellar/accounts/${address}/automations/${id}`, undefined, true),
  /** One link that pays many people a share each. */
  giveaway: (id: string) => call<{ state: 'open' | 'claimed' | 'cancelled' | 'expired'; asset: string; amount: string; shares: number; left: number; note: string | null; from: string | null; expiresAt: number }>('GET', `/v1/stellar/giveaways/${encodeURIComponent(id)}`),
  giveaways: (address: string) => call<{ items: GiveawayItem[] }>('GET', `/v1/stellar/accounts/${address}/giveaways`, undefined, true),
  createGiveaway: (address: string, body: GiveawayInput) => call<{ id: string; endsAt: string }>('POST', `/v1/stellar/accounts/${address}/giveaways`, body, true),
  claimGiveaway: (address: string, id: string) => call<{ amount: string; asset: string; hash: string | null }>('POST', `/v1/stellar/accounts/${address}/giveaways/${encodeURIComponent(id)}/claim`, {}, true),
  stopGiveaway: (address: string, id: string) => call<{ ok: true; sessionKey: string; onChain: boolean }>('DELETE', `/v1/stellar/accounts/${address}/giveaways/${id}`, undefined, true),
  /** Apps this account lets see its balance and payments. */
  sharedApps: (address: string) => call<{ items: { appId: string; name: string; networks?: boolean; since: string }[] }>('GET', `/v1/stellar/accounts/${address}/shared-apps`, undefined, true),
  shareWith: (address: string, appId: string, networks = false) => call<{ ok: true }>('POST', `/v1/stellar/accounts/${address}/shared-apps`, { appId, networks }, true),
  stopSharing: (address: string, appId: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/shared-apps/${encodeURIComponent(appId)}`, undefined, true),
  /** A schedule an app proposed, before the person approves it. */
  appSchedule: (appId: string, id: string) => call<{ schedule: AppSchedule }>('GET', `/v1/connect/apps/${encodeURIComponent(appId)}/schedules/${encodeURIComponent(id)}`),
  schedule: (address: string, body: { to: string; asset: Asset; amount: string; everySecs: number; label?: string; sessionSecret: string; firstAt?: number; scheduleId?: string }) =>
    call<{ id: string }>('POST', `/v1/stellar/accounts/${address}/recurring`, body, true),
  stopRecurring: (address: string, id: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/recurring/${id}`, undefined, true),
}

export interface AppSchedule {
  id: string
  status: string
  to: string
  asset: Asset
  amount: string
  everySecs: number
  payments: number
  total: string
  label: string
  runFeeUsdc: string
}

export interface BillProduct {
  id: string
  category: 'airtime' | 'data' | 'electricity' | 'tv'
  name: string
  provider: string
  amountNgn: number | null
  customer: 'phone' | 'meter' | 'smartcard'
}
export interface BillOrder {
  id: string
  category: string
  product: string
  customerId: string
  amountNgn: number
  amountUsdc: string
  status: 'awaiting_payment' | 'paid' | 'delivered' | 'failed' | 'refunded' | 'expired' | 'cancelled'
  token: string | null
  error: string | null
  refundTx: string | null
  createdAt: string
}
export interface Merchant {
  id: string
  name: string
  address: string
  category: string
  website: string | null
  logoUrl: string | null
}

export const bills = {
  catalog: (category: BillProduct['category']) => call<{ provider: string; ngnPerUsd: number; needsCustomer?: boolean; items: BillProduct[] }>('GET', `/v1/stellar/bills/catalog?category=${category}`),
  verify: (productId: string, customerId: string) => call<{ name: string }>('POST', '/v1/stellar/bills/verify', { productId, customerId }),
  order: (address: string, body: { productId: string; customerId: string; amountNgn?: number }) =>
    call<{ orderId: string; requestId: string; to: string; amountUsdc: string; amountNgn: number }>('POST', `/v1/stellar/accounts/${address}/bills`, body, true),
  list: (address: string) => call<{ items: BillOrder[] }>('GET', `/v1/stellar/accounts/${address}/bills`, undefined, true),
  cancel: (address: string, id: string) => call<{ ok: true }>('POST', `/v1/stellar/accounts/${address}/bills/${id}/cancel`, {}, true),
}

/** The wallet's email for security alerts (new-device sign-ins, passkey changes, recovery, lock) and receipts for money received. */
export const stellarEmail = {
  get: (address: string) => call<{ email: string | null; verified: boolean; receipts: boolean }>('GET', `/v1/stellar/accounts/${address}/email`, undefined, true),
  receipts: (address: string, on: boolean) => call<{ receipts: boolean }>('PUT', `/v1/stellar/accounts/${address}/email/receipts`, { on }, true),
  start: (address: string, email: string) => call<{ sent: true; to: string }>('POST', `/v1/stellar/accounts/${address}/email/start`, { email }, true),
  verify: (address: string, code: string) => call<{ verified: true; email: string }>('POST', `/v1/stellar/accounts/${address}/email/verify`, { code }, true),
  remove: (address: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/email`, undefined, true),
}

/** Klyro usernames: pay @name instead of an address. */
export const usernames = {
  /** `was`: the name typed is one this person has since changed. */
  resolve: (name: string) => call<{ name: string; address: string; was?: string }>('GET', `/v1/stellar/usernames/${encodeURIComponent(name.trim().toLowerCase().replace(/^@/, '').replace(/@klyro$/, ''))}`),
  of: (address: string) => call<{ name: string | null; expiresAt: string | null; graceDays: number; priceUsdc: string }>('GET', `/v1/stellar/usernames?address=${address}`),
  quote: (address: string, name: string) =>
    call<{ name: string; available: boolean; renew?: boolean; reason?: string; tier?: 'standard' | 'premium'; priceUsdc: string }>('GET', `/v1/stellar/accounts/${address}/username/quote?name=${encodeURIComponent(name)}`, undefined, true),
  /** Opens an order for a premium name, for 12, 24 or 36 months. Pay `action` with `requestId` and it is granted when that confirms. */
  order: (address: string, name: string, months: number, networks?: string[]) =>
    call<{ orderId: string; name: string; kind: 'buy' | 'renew'; months: number; priceUsdc: string; requestId: string; action: StellarAction }>('POST', `/v1/stellar/accounts/${address}/username/order`, { name, months, networks }, true),
  remove: (address: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/username`, undefined, true),
}
/** Pay by phone: link this wallet's number with an SMS code; find a wallet by number. */
export const phones = {
  mine: (address: string) => call<{ phone: string | null; verifiedAt: string | null; enabled: boolean }>('GET', `/v1/stellar/accounts/${address}/phone`, undefined, true),
  start: (address: string, phone: string) => call<{ sentTo: string; expiresInMinutes: number }>('POST', `/v1/stellar/accounts/${address}/phone/start`, { phone }, true),
  verify: (address: string, phone: string, code: string) => call<{ phone: string }>('POST', `/v1/stellar/accounts/${address}/phone/verify`, { phone, code }, true),
  remove: (address: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/phone`, undefined, true),
  lookup: (address: string, phone: string) => call<{ address: string; name: string | null }>('GET', `/v1/stellar/accounts/${address}/phone-lookup?phone=${encodeURIComponent(phone)}`, undefined, true),
}
/** A Nigerian mobile number in any usual form (the server has the same rule). */
export const looksLikePhone = (s: string) => /^(?:\+?234|0)[789][01]\d{8}$/.test(s.replace(/[\s()-]/g, ''))
/** 0803 123 4567 */
export const prettyPhone = (s: string) => {
  const d = s.replace(/[\s()-]/g, '').replace(/^\+?234/, '0')
  return d.length === 11 ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : s
}

/** What can be a Klyro ID: victor, @victor or victor@klyro (the server has the full rules). */
export const looksLikeUsername = (s: string) => /^@?[a-z0-9_]{3,20}(@klyro)?$/i.test(s.trim())

export const merchants = {
  list: (q?: string) => call<{ items: Merchant[] }>('GET', `/v1/stellar/merchants${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  lookup: (address: string) => call<{ merchant: Merchant | null }>('GET', `/v1/stellar/merchants/lookup?address=${address}`),
  register: (address: string, body: { name: string; category: string; website?: string; logoUrl?: string; address?: string }) => call<{ status: string }>('POST', `/v1/stellar/accounts/${address}/merchant`, body, true),
  mine: (address: string) => call<{ items: (Merchant & { status: string; note: string | null })[] }>('GET', `/v1/stellar/accounts/${address}/merchant`, undefined, true),
}

export interface DevApp {
  id: string
  name: string
  origins: string[]
  keyPrefix: string
  webhookUrl: string | null
  /** Where naira collections are paid out in USDC (the owner's Klyro wallet unless set). */
  settlementAddress: string
  /** Who pays Klyro's 0.5% on payment requests, unless a request says otherwise. */
  feePaidBy: 'merchant' | 'payer'
  /** The read-only key's prefix, if one was made. */
  readKeyPrefix: string | null
  createdAt: string
}
/** A webhook Klyro sent, or is still trying to send. */
export interface Delivery {
  id: string
  event: string
  /** The order, payout or request it is about. */
  subject: string | null
  status: 'waiting' | 'delivered' | 'failed'
  attempts: number
  error: string | null
  nextAt: string | null
  createdAt: string
}
/** What is going wrong for an app this week. */
export interface AppProblems {
  /** Its latest payouts, when every one of them expired unpaid. */
  unpaidPayouts: { ids: string[]; lastAt: string } | null
  failures: { method: string; path: string; status: number; code: string | null; reason: string | null; count: number; lastAt: string }[]
}
/** Klyro's share of each payment, in hundredths of a percent, always taken inside the payment. */
export interface Pricing {
  paymentFeeBps: number
}
export const devApps = {
  list: (address: string) => call<{ items: DevApp[]; pricing: Pricing }>('GET', `/v1/stellar/accounts/${address}/apps`, undefined, true),
  create: (address: string, body: { name: string; origins: string[]; webhookUrl?: string }) => call<{ id: string; apiKey: string; webhookSecret: string }>('POST', `/v1/stellar/accounts/${address}/apps`, body, true),
  update: (address: string, id: string, body: { name?: string; origins?: string[]; webhookUrl?: string | null; settlementAddress?: string | null; feePaidBy?: 'merchant' | 'payer' }) => call<{ ok: true }>('PUT', `/v1/stellar/accounts/${address}/apps/${id}`, body, true),
  rotate: (address: string, id: string) => call<{ apiKey: string }>('POST', `/v1/stellar/accounts/${address}/apps/${id}/rotate`, undefined, true),
  remove: (address: string, id: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/apps/${id}`, undefined, true),
  readKey: (address: string, id: string) => call<{ apiKey: string }>('POST', `/v1/stellar/accounts/${address}/apps/${id}/read-key`, undefined, true),
  removeReadKey: (address: string, id: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/apps/${id}/read-key`, undefined, true),
  webhookSecret: (address: string, id: string) => call<{ webhookSecret: string }>('GET', `/v1/stellar/accounts/${address}/apps/${id}/webhook-secret`, undefined, true),
  webhooks: (address: string, id: string, q: { failed?: boolean; before?: string }) =>
    call<{ items: Delivery[]; before: string | null }>('GET', `/v1/stellar/accounts/${address}/apps/${id}/webhooks?failed=${q.failed ? 1 : 0}${q.before ? `&before=${q.before}` : ''}`, undefined, true),
  /** Sends one undelivered webhook again, or every one Klyro gave up on. */
  resend: (address: string, id: string, delivery?: string) => call<{ ok: true; sent: number }>('POST', `/v1/stellar/accounts/${address}/apps/${id}/webhooks/resend`, { delivery }, true),
  rotateWebhookSecret: (address: string, id: string) => call<{ webhookSecret: string }>('POST', `/v1/stellar/accounts/${address}/apps/${id}/webhook-secret/rotate`, undefined, true),
  problems: (address: string, id: string) => call<AppProblems>('GET', `/v1/stellar/accounts/${address}/apps/${id}/problems`, undefined, true),
  usage: (address: string, id: string) =>
    call<{ days: { day: string; metric: string; count: number; amount: number }[]; month: { calls: number; transactions: number; paymentVolumeUsd: number; estimateUsd: number }; pricing: Pricing }>('GET', `/v1/stellar/accounts/${address}/apps/${id}/usage`, undefined, true),
}

export interface SwapQuoteStellar {
  from: Asset
  to: Asset
  amount: string
  /** Klyro's swap fee, in the input token, taken from `amount`. */
  fee: string
  feeBps: number
  amountOut: string
  minOut: string
  slippageBps: number
  price: number
  router: string
  network: string
  deadline: number
}
export const stellarSwap = {
  quote: (from: Asset, to: Asset, amount: string, slippageBps: number) =>
    call<SwapQuoteStellar>('GET', `/v1/stellar/swap/quote?from=${from}&to=${to}&amount=${encodeURIComponent(amount)}&slippageBps=${slippageBps}`),
}

/** A wallet account that can pay the bridge itself, and the tokens it pays in. */
/** The networks where the wallet's own EVM account can pay the bridge. */
export type EvmOrigin = 'base' | 'monad' | 'ethereum' | 'arbitrum' | 'optimism'
/** The wallet's own Solana account, by the bridge's name for the network. */
export type SolOrigin = 'sol'
export interface BridgeOrigin {
  chain: 'stellar' | 'sui' | 'starknet'
  assets: string[]
}
export interface BridgeDestination {
  /** Solana only. */
  mint?: string
  token?: string
  assetId: string
  chain: string
  chainName: string
  symbol: string
  decimals: number
}
/** Money in, read from the chain. `why`: what a payment from Klyro's own account was; `refundOf`: the payment a refund gives back. */
export interface Incoming {
  asset: string
  from: string
  amount: string
  at: string
  tx: string
  why?: 'refund' | 'bought' | 'swapped' | 'payout'
  refundOf?: string | null
}
/** One send from the wallet's own account on another network. */
export interface FarSend {
  id: string
  network: string
  to: string
  asset: string
  amount: string
  tx: string | null
  status: 'pending' | 'confirmed' | 'failed'
  at: string
  explorer: string | null
  /** The money went into a claim link: where that stands. */
  link?: 'open' | 'claimed' | 'cancelled' | 'preparing'
}
/** A payment from Klyro's own account, in words. */
export const FROM_KLYRO = { refund: 'Klyro refund', bought: 'Bought with naira', swapped: 'Swapped to your balance', payout: 'Paid through Klyro' } as const
export interface Arrives {
  amount: string
  asset: string
  network: string
  exact: boolean
  state: 'on_the_way' | 'arrived' | 'returned'
}
/** "About 1,122.4 MON on Monad", for a receipt. */
export const arrivesText = (a: Arrives) => `${a.exact ? '' : 'About '}${Number(a.amount).toLocaleString('en-US', { maximumFractionDigits: 6 })} ${a.asset} on ${a.network}`
export interface BridgeOrder {
  id: string
  asset: 'XLM' | 'USDC'
  amount: string
  to: { chain: string; chainName: string; symbol: string; recipient: string }
  expectedOut: string
  minOut: string
  klyroFee: string | null
  status: 'awaiting_deposit' | 'deposited' | 'processing' | 'success' | 'incomplete' | 'refunding' | 'refunded' | 'failed' | 'expired'
  depositTx: string | null
  destTx: string | null
  refund: { amount: string; tx: string | null } | null
  error: string | null
  deadline: string
  createdAt: string
}
export interface CrossChainRoute {
  /** The network's own coin, when USDC sent this way can become it on arrival, and the exchange that swaps it. */
  swapsTo?: string | null
  swapsBy?: string | null
  from: string
  to: string
  token: 'USDC'
  protocol: 'cctp' | 'near_intents'
  nativeUsdc: boolean
  available: boolean
  reason: string | null
  fees: { klyroBps: number | null; flatUsdc?: number; protocol: string | null; network: string }
  limits: { minUsdc: number; maxUsdc: number } | null
  etaSecs: number | null
  etaNote: string | null
  notes: string[]
}
export type CrossChainStatus = 'awaiting_payment' | 'paid' | 'burned' | 'attested' | 'completed' | 'refunded' | 'failed' | 'expired' | 'requires_attention'
export interface CrossChainTransfer {
  id: string
  from: string
  to: string
  recipient: string
  amount: string
  fee: string
  networkFee: string
  toName: string
  status: CrossChainStatus
  stages: { paid: string | null; burned: string | null; attested: boolean; minted: string | null }
  received: string | null
  refund: { amount: string; tx: string } | null
  error: string | null
  /** Set when the USDC becomes the network's own coin on arrival. */
  swap?: { asset: string; minOut: string; out: string | null; state: 'swapping' | 'returning' | 'coming_back' | 'refunding' | 'swapped' | 'returned' | null; explorer: string | null } | null
  explorer: { burn: string | null; mint: string | null }
  deadline: string
  createdAt: string
  updatedAt: string
}
export interface ReceiveSource {
  /** The bridge's minimum right now, in dollars, when it is more than a few. */
  minUsd?: number
  assetId: string
  chain: string
  chainName: string
  symbol: string
  decimals: number
  /** The token's contract. */
  token?: string
}
export type ReceiveStatus = 'awaiting_deposit' | 'deposited' | 'processing' | 'incomplete' | 'received' | 'credited' | 'refunded' | 'failed' | 'expired' | 'requires_attention'
export interface ReceiveOrder {
  id: string
  from: { chain: string; chainName: string; symbol: string }
  amount: string
  /** No set amount: any deposit of at least `amount` is swapped. */
  flexible?: boolean
  deposit: { address: string; memo: string | null }
  refundTo: string
  /** Someone else's Stellar address this pays; `paidBack` when they could not take it and it came to the wallet. */
  payTo?: string | null
  paidBack?: boolean
  /** After Klyro's fee. */
  netUsdc?: string
  minNetUsdc?: string
  expectedUsdc: string
  minUsdc: string
  klyroFeeBps: number
  klyroFlatUsdc: string
  status: ReceiveStatus
  received: string | null
  credited: string | null
  originTx: string | null
  destTx: string | null
  creditTx: string | null
  error: string | null
  deadline: string
  createdAt: string
}
/** The wallet's own notes and tags on its payments, private to it and on every device. */
export const paymentNotes = {
  list: (address: string) => call<{ items: { id: string; note: string; tag: string; updatedAt: string }[] }>('GET', `/v1/stellar/accounts/${address}/notes`, undefined, true),
  put: (address: string, id: string, body: { note: string; tag: string }) =>
    call<{ item?: { id: string; note: string; tag: string; updatedAt: string }; removed?: boolean }>('PUT', `/v1/stellar/accounts/${address}/notes/${encodeURIComponent(id)}`, body, true),
}

/** Receiving BTC, USDT, USDC and MON from other chains as USDC in the account (NEAR Intents 1Click). */
export const receiveCrypto = {
  options: () => call<{ available: boolean; reason?: string; sources: ReceiveSource[]; feeBps?: number; flatUsdc?: number }>('GET', '/v1/stellar/receive/options'),
  create: (address: string, body: { sourceAsset: string; amount?: string; refundTo: string; payTo?: string }) => call<{ order: ReceiveOrder; timeEstimateSecs: number | null; firstTime?: boolean }>('POST', `/v1/stellar/accounts/${address}/receive`, body, true),
  /** What would arrive after Klyro's fee. Nothing is created. */
  price: (address: string, body: { sourceAsset: string; amount: string; refundTo: string; payTo?: string }) => call<{ price: { netUsdc: string; minNetUsdc: string } }>('POST', `/v1/stellar/accounts/${address}/receive`, { ...body, dry: true }, true),
  list: (address: string) => call<{ items: ReceiveOrder[] }>('GET', `/v1/stellar/accounts/${address}/receive`, undefined, true),
  get: (address: string, id: string) => call<{ order: ReceiveOrder }>('GET', `/v1/stellar/accounts/${address}/receive/${id}`, undefined, true),
}

/** Cross-chain USDC by Circle CCTP (Stellar → Base), through Klyro. */
/** This account's address on Injective, and what is happening to the INJ sent there. */
export interface InjectiveIn {
  /** Their own wallet's `inj1…` address: shown instead of the swap address. Null where wallets on Injective are off. */
  own?: string | null
  address: string
  evmAddress: string
  minInj: string
  gasKeptInj: string
  usdcPerInj: string | null
  fees: { bps: number; flatUsdc: number }
  swaps: { id: string; inj: string; stage: 'swapping' | 'moving' | 'done'; usdc: string | null; fee: string | null; note: string | null; createdAt: string }[]
}
export const crossChain = {
  injective: (address: string) => call<InjectiveIn>('POST', `/v1/stellar/accounts/${address}/cross-chain/injective`, {}, true),
  routes: () => call<{ routes: CrossChainRoute[] }>('GET', '/v1/cross-chain/routes'),
  fee: (to: string) => call<{ to: string; networkFee: string; feeBps: number }>('GET', `/v1/cross-chain/fee?to=${to}`),
  /** USDC into that network's own coin, delivered there: the price and every fee, paid on top of `amount`. */
  swapQuote: (to: string, amount: string) => call<{ asset: string; amountOut: string; minOut: string; networkFee: string; fee: string; total: string }>('GET', `/v1/cross-chain/swap/quote?to=${to}&amount=${amount}`),
  create: (address: string, body: { to: string; recipient: string; amount: string; swap?: { minOut: string } }) =>
    call<{ transfer: CrossChainTransfer; requestId: string; action: StellarAction }>('POST', `/v1/stellar/accounts/${address}/cross-chain`, body, true),
  get: (address: string, id: string) => call<{ transfer: CrossChainTransfer }>('GET', `/v1/stellar/accounts/${address}/cross-chain/${id}`, undefined, true),
  list: (address: string) => call<{ items: CrossChainTransfer[] }>('GET', `/v1/stellar/accounts/${address}/cross-chain`, undefined, true),
}

export const bridge = {
  options: () => call<{ available: boolean; reason?: string; origins?: BridgeOrigin[]; /** Base and Monad: paid from the EVM send screen. */ evmOrigins?: { chain: string; assets: string[] }[]; destinations: BridgeDestination[] }>('GET', '/v1/stellar/bridge/options'),
  /** From Stellar: a payment to Klyro (`action`). From Sui or Starknet: a transfer the wallet makes there (`pay`). */
  quote: (address: string, body: { from?: BridgeOrigin['chain'] | EvmOrigin | SolOrigin; asset: string; amount: string; destAsset: string; recipient: string }) =>
    call<{ order: BridgeOrder; timeEstimateSecs: number | null; klyroFee: { asset: string; amount: string; bps: number } | null; requestId?: string; action?: StellarAction; pay?: { chain: BridgeOrigin['chain'] | EvmOrigin | SolOrigin; from: string; to: string; asset: string; amount: string } }>('POST', `/v1/stellar/accounts/${address}/bridge`, body, true),
  /** A price only: what the bridge would pay out. Nothing is created. */
  preview: (address: string, body: { from?: BridgeOrigin['chain'] | EvmOrigin | SolOrigin; asset: string; amount: string; destAsset: string; recipient: string }) =>
    call<{ preview: { amountOut: string; minOut: string; symbol: string; timeEstimateSecs: number | null } }>('POST', `/v1/stellar/accounts/${address}/bridge`, { ...body, dry: true }, true),
  deposit: (address: string, id: string, txHash: string) => call<{ order: BridgeOrder }>('POST', `/v1/stellar/accounts/${address}/bridge/${id}/deposit`, { txHash }, true),
  list: (address: string) => call<{ items: BridgeOrder[] }>('GET', `/v1/stellar/accounts/${address}/bridge`, undefined, true),
  get: (address: string, id: string) => call<{ order: BridgeOrder }>('GET', `/v1/stellar/accounts/${address}/bridge/${id}`, undefined, true),
}

export interface CashoutFrom { chain: string; asset: string; amount: string; refundTo: string }
export interface CashoutOrder {
  id: string
  amountNgn: string
  amountUsdc: string
  rate: string
  bank: { name: string; code: string; accountLast4: string; accountName: string }
  klyroFeeUsdc: string | null
  /** `converting`: paid with another coin, which is being swapped. */
  status: 'awaiting_deposit' | 'converting' | 'deposited' | 'processing' | 'success' | 'refund_due' | 'refunding' | 'refunded' | 'failed' | 'expired'
  /** The coin that pays, when it is not USDC in the Klyro balance. The amounts are estimates until it has been swapped. */
  from?: { chain: string; asset: string; amount: string; refundTo: string } | null
  depositTx: string | null
  paidNgn: string | null
  refund: { amount: string; tx: string | null } | null
  error: string | null
  deadline: string
  createdAt: string
}

/** Cash out USDC to a Nigerian bank account (Linq). */
/** Klyro's cash-out fee on `usdc`, before its cap. */
export const cashoutFeeOf = (usdc: number, o: { feeBps: number; feeMinUsdc?: number }) => (o.feeBps ? Math.max((usdc * o.feeBps) / 10_000, o.feeMinUsdc ?? 0) : 0)
export const cashout = {
  options: () => call<{ enabled: boolean; reason?: string; banks: { name: string; code: string }[]; rate: number | null; feeBps: number; feeMinUsdc?: number }>('GET', '/v1/stellar/cashout/options'),
  verifyBank: (address: string, body: { bankCode: string; accountNumber: string }) => call<{ accountName: string; bankName: string | null }>('POST', `/v1/stellar/accounts/${address}/cashout/verify-bank`, body, true),
  create: (address: string, body: { bankCode: string; accountNumber: string; amountNgn: number; viaApp?: string }) =>
    call<{ order: CashoutOrder; klyroFee: { asset: 'USDC'; amount: string; bps: number } | null; requestId: string; action: StellarAction }>('POST', `/v1/stellar/accounts/${address}/cashout`, body, true),
  /** Cashing out a coin on another network: what it would pay. Nothing is opened. */
  quoteAny: (address: string, from: CashoutFrom) => call<{ quote: { expectedNgn: string; minNgn: string; rate: string; amountUsdc: string; klyroFeeUsdc: string; swapFeeUsdc: string } }>('POST', `/v1/stellar/accounts/${address}/cashout/any`, { dry: true, from }, true),
  /** Opens it: one payment to `deposit`, and Klyro swaps the coin and pays the bank. */
  createAny: (address: string, body: { bankCode: string; accountNumber: string; from: CashoutFrom }) =>
    call<{ order: CashoutOrder; deposit: { chain: string; asset: string; amount: string; address: string; memo: string | null; expiresAt: string } }>('POST', `/v1/stellar/accounts/${address}/cashout/any`, body, true),
  deposit: (address: string, id: string, txHash: string) => call<{ order: CashoutOrder }>('POST', `/v1/stellar/accounts/${address}/cashout/${id}/deposit`, { txHash }, true),
  cancel: (address: string, id: string) => call<{ ok: true }>('POST', `/v1/stellar/accounts/${address}/cashout/${id}/cancel`, {}, true),
  list: (address: string, query = '') => call<{ items: CashoutOrder[]; nextCursor: string | null }>('GET', `/v1/stellar/accounts/${address}/cashout${query}`, undefined, true),
  get: (address: string, id: string) => call<{ order: CashoutOrder }>('GET', `/v1/stellar/accounts/${address}/cashout/${id}`, undefined, true),
}

export interface OnrampOrder {
  id: string
  amountUsdc: string
  feeUsdc: string
  deliverUsdc: string
  amountNgn: string
  linqFeeNgn: string | null
  rate: string
  payTo: { bank: string; accountNumber: string; accountName: string }
  expiresAt: string
  status: 'awaiting_payment' | 'processing' | 'received' | 'delivered' | 'failed' | 'expired' | 'refunding' | 'refunded'
  deliveredTx: string | null
  error: string | null
  createdAt: string
}

/** Buy USDC with naira (Linq). */
export const onramp = {
  options: () => call<{ enabled: boolean; reason?: string; rate: number | null; partnerFee?: { ngn: number; bps: number }; feeBps: number; minNgn: number; maxNgn: number }>('GET', '/v1/stellar/onramp/options'),
  customer: (address: string) =>
    call<{ customer: { firstName: string; lastName: string; email: string; phone: string; verified: boolean; bankName: string | null; accountLast4: string | null; bankAccountName: string | null; nameMatches: boolean } | null }>('GET', `/v1/stellar/accounts/${address}/onramp/customer`, undefined, true),
  /** nameMatches is false when the bank's name for the account differs from the name given: flagged for review, not blocked. */
  verify: (address: string, body: { firstName: string; lastName: string; email: string; phone: string; nin: string; birthDate: string; bankCode: string; accountNumber: string }) =>
    call<{ verified: boolean; nameMatches: boolean; bankAccountName: string }>('POST', `/v1/stellar/accounts/${address}/onramp/customer`, body, true),
  create: (address: string, amountNgn: number) => call<{ order: OnrampOrder }>('POST', `/v1/stellar/accounts/${address}/onramp`, { amountNgn }, true),
  list: (address: string) => call<{ items: OnrampOrder[] }>('GET', `/v1/stellar/accounts/${address}/onramp`, undefined, true),
  get: (address: string, id: string) => call<{ order: OnrampOrder }>('GET', `/v1/stellar/accounts/${address}/onramp/${id}`, undefined, true),
}

/** A token Klyro can buy with naira and deliver to your own account on its chain. */
export interface BuyDestination { assetId: string; chain: string; chainName: string; symbol: string; decimals: number; recipient: string; /** Klyro has no account of theirs there: the buyer types the address. */ typed?: boolean }
export type BuyStage = 'AWAITING_DEPOSIT' | 'PROCESSING' | 'SETTLING' | 'COMPLETED' | 'REFUNDED' | 'FAILED'
export interface BuyOrder {
  id: string
  stage: BuyStage
  amountNgn: string
  usdc: string
  payTo: { bank: string; accountNumber: string; accountName: string }
  expiresAt: string
  to: { chain: string; chainName: string; symbol: string; recipient: string }
  expectedOut: string | null
  destTx: string | null
  refund: { usdc: string; tx: string | null } | null
  note: string | null
  createdAt: string
}
/** The Bitcoin address this wallet derived from its passkey, and what is at it. Klyro never holds the key. */
export interface BtcWallet {
  enabled: boolean
  reason?: string
  address: string | null
  sats: number
  pendingSats: number
  balanceKnown?: boolean
}
export const btc = {
  get: (address: string) => call<BtcWallet>('GET', `/v1/stellar/accounts/${address}/btc`, undefined, true),
  register: (address: string, btcAddress: string) => call<BtcWallet>('PUT', `/v1/stellar/accounts/${address}/btc`, { address: btcAddress }, true),
  /** What the phone needs to build a send: this wallet's outputs and the fee rates (sat/vB). */
  sendInfo: (address: string) =>
    call<{ address: string; utxos: { txid: string; vout: number; value: number; confirmed: boolean }[]; fees: { fast: number; normal: number; slow: number; min: number }; klyroFee?: { address: string; bps: number; minSats: number } | null }>('GET', `/v1/stellar/accounts/${address}/btc/send-info`, undefined, true),
  /** Passes a transaction signed on the phone to the Bitcoin network. `order`: the swap it pays, so the bridge is told at once. */
  broadcast: (address: string, hex: string, order?: string) => call<{ txid: string }>('POST', `/v1/stellar/accounts/${address}/btc/broadcast`, { hex, ...(order ? { order } : {}) }, true),
}

/** The wallet's own Solana account. Klyro holds no key: the phone signs (lib/sol.ts). Amounts are whole units, as text. */
export interface SolWallet {
  enabled: boolean
  reason?: string
  address: string | null
  sol: string
  usdc: string
  /** Not sent by a server from before USDT. */
  usdt?: string
  balanceKnown?: boolean
}
export const sol = {
  get: (wallet: string) => call<SolWallet>('GET', `/v1/stellar/accounts/${wallet}/sol`, undefined, true),
  register: (wallet: string, address: string) => call<SolWallet>('PUT', `/v1/stellar/accounts/${wallet}/sol`, { address }, true),
  sendInfo: (wallet: string, to: string) => call<import('./solTx').SolInfo>('GET', `/v1/stellar/accounts/${wallet}/sol/send-info?to=${encodeURIComponent(to)}`, undefined, true),
  broadcast: (wallet: string, tx: string) => call<{ id: string }>('POST', `/v1/stellar/accounts/${wallet}/sol/broadcast`, { tx }, true),
  status: (id: string, lastValid: number) => call<{ state: 'pending' | 'done' | 'failed' | 'expired' }>('GET', `/v1/solana/tx/${id}?lastValid=${lastValid}`),
}

/** Buy any token with naira (₦ → Linq → USDC → NEAR Intents → your account there). */
export const buy = {
  options: (address: string) => call<{ enabled: boolean; reason?: string; minNgn?: number; maxNgn?: number; destinations: BuyDestination[] }>('GET', `/v1/stellar/accounts/${address}/buy/options`, undefined, true),
  quote: (address: string, amountNgn: number, destAsset: string, recipient?: string) =>
    call<{ amountNgn: number; rate: number; usdc: string; fees: { klyroUsdc: string; bridgeUsdc: string }; expectedOut: string; minOut: string; timeEstimateSecs: number; to: { chain: string; chainName: string; symbol: string; recipient: string } }>('POST', `/v1/stellar/accounts/${address}/buy/quote`, { amountNgn, destAsset, recipient }, true),
  create: (address: string, amountNgn: number, destAsset: string, recipient?: string) => call<{ order: BuyOrder }>('POST', `/v1/stellar/accounts/${address}/buy`, { amountNgn, destAsset, recipient }, true),
  list: (address: string) => call<{ items: BuyOrder[] }>('GET', `/v1/stellar/accounts/${address}/buy`, undefined, true),
}

/** A Sui transfer as the device asks for it: from the wallet's shared account, or moving the old address's funds into it. */
type SuiReview = { id: string | null; challenge: string | null; txBytes?: string; plan?: SuiPlan | null; fee?: { to: string; units: string }; blocked: boolean; preview: { title: string; summary: string; effects: { asset: string; delta: string }[]; risks: Risk[] } }
/** A claim link this wallet made on Sui. */
export interface SuiLinkItem {
  key: string
  asset: 'SUI' | 'USDC'
  amount: string
  note: string | null
  state: 'open' | 'claimed' | 'cancelled' | 'unknown'
  at: string
}
export interface SuiRequest {
  /** Klyro's fee inside the transaction, as the server declared it for the review (base units). */
  fee?: { to: string; units: string }
  publicKey: string
  /** A swap (DeepBook): `asset` is what is sold, `minOut` the least of the other to receive; `to` is empty. */
  /** `keep`: the wallet's Sui address stays while its devices change (`signer`: the account that will sign for it, null for the first of two steps). */
  kind?: 'swap' | 'link' | 'unlink' | 'keep'
  signer?: string | null
  /** With `signer`: the wallet's recovery code, which may sign there too. */
  code?: string | null
  /** A claim link being made or cancelled: the address of its key. */
  link?: string
  minOut?: string
  to: string
  asset: 'SUI' | 'USDC'
  amount: string
  wallet?: string
  from?: 'shared' | 'legacy'
  /** With 'legacy': the earlier address (default: this passkey's own address). */
  fromAddress?: string
}
/** A Sui multisig's keys (base64, 33-byte passkey keys): devices each send alone; `threshold` guardians together. */
export interface SuiPlan {
  devices: string[]
  guardians: string[]
  threshold: number
}
export interface SuiHome {
  network: string
  address: string
  plan: SuiPlan
  /** The wallet's passkeys (= plan.devices). */
  members: string[]
  balances: Record<string, string>
  /** Earlier addresses that still hold funds, and who can move them into this account. */
  earlier: { address: string; plan: SuiPlan | null; balances: Record<string, string>; mover: 'device' | 'guardians' | 'none'; rescues: { id: string; asset: string }[] }[]
  /** The devices changed and the address people know can stay, with this many approvals from one of `devices`. */
  keep?: { address: string; steps: number; devices: string[] } | null
  /** The recovery code that opens this address too; null: none; absent: this server can't set one. */
  code?: string | null
}
export interface SuiRescue {
  id: string
  ward: string
  from: string
  to: string
  asset: 'SUI' | 'USDC'
  amount: string
  txBytes: string
  challenge: string
  plan: SuiPlan
  signed: string[]
  status: 'collecting' | 'sending' | 'sent' | 'failed' | 'expired'
  digest: string | null
  explorer: string | null
  error: string | null
  expiresAt: number
}
type SuiKeep = SuiReview & { done?: boolean; asset?: 'SUI' | 'USDC'; signer?: string | null; code?: string | null }
const keepRequest = (r: SuiKeep, wallet: string, publicKey: string) => ({ ...r, request: { kind: 'keep', signer: r.signer ?? null, code: r.code ?? null, publicKey, wallet, to: '', asset: r.asset ?? 'SUI', amount: '0' } as SuiRequest })
type SuiConfig = { enabled: boolean; network?: string; sponsor?: string }
let suiConfig: Promise<SuiConfig> | null = null
/** One Sui home read per wallet at a time, reused for 5s: Pay, the Sui panel and the balance all ask at once. */
const suiHomes = new Map<string, { at: number; p: Promise<SuiHome> }>()
export const sui = {
  /** Fixed per deployment: read once per page load (a failed read is retried next time). */
  config: () => (suiConfig ??= call<SuiConfig>('GET', '/v1/sui/config').catch((e) => ((suiConfig = null), Promise.reject(e)))),
  account: (publicKey: string) => call<{ address: string; balances: Record<string, string> }>('GET', `/v1/sui/account?publicKey=${encodeURIComponent(publicKey)}`),
  prepare: (body: SuiRequest) =>
    call<{ id: string | null; challenge: string | null; txBytes?: string; plan?: SuiPlan | null; fee?: { to: string; units: string }; blocked: boolean; preview: { title: string; summary: string; effects: { asset: string; delta: string }[]; risks: Risk[] } }>('POST', '/v1/sui/prepare', body).then((r) => ({ ...r, request: body })),
  /** Claim links: the wallet's own, making one and cancelling one (both signed like a send). */
  links: (wallet: string) => call<{ items: SuiLinkItem[] }>('GET', `/v1/stellar/accounts/${wallet}/sui/links`, undefined, true),
  linkPrepare: (wallet: string, body: { publicKey: string; key: string; asset: 'SUI' | 'USDC'; amount: string; note?: string }) =>
    call<SuiReview>('POST', `/v1/stellar/accounts/${wallet}/sui/links`, body, true).then((r) => ({ ...r, request: { kind: 'link', link: body.key, publicKey: body.publicKey, wallet, to: body.key, asset: body.asset, amount: body.amount } as SuiRequest })),
  linkCancel: (wallet: string, publicKey: string, l: { key: string; asset: 'SUI' | 'USDC'; amount: string }) =>
    call<SuiReview & { to?: string }>('POST', `/v1/stellar/accounts/${wallet}/sui/links/${l.key}/cancel`, { publicKey }, true).then((r) => ({ ...r, request: { kind: 'unlink', link: l.key, publicKey, wallet, to: r.to ?? '', asset: l.asset, amount: l.amount } as SuiRequest })),
  /** One step of keeping the wallet's Sui address after its devices changed. */
  keep: (wallet: string, publicKey: string) => call<SuiKeep>('POST', `/v1/stellar/accounts/${wallet}/sui/keep`, { publicKey }, true).then((r) => keepRequest(r, wallet, publicKey)),
  /** One step of naming the recovery code on the wallet's Sui address (`owner`), or taking it off (null). */
  cover: (wallet: string, publicKey: string, owner: string | null) => call<SuiKeep>('POST', `/v1/stellar/accounts/${wallet}/sui/recovery`, { publicKey, owner }, true).then((r) => keepRequest(r, wallet, publicKey)),
  /** For whoever opens a link. */
  link: (key: string) => call<{ state: 'open' | 'claimed' | 'cancelled'; asset: 'SUI' | 'USDC'; amount: string; note: string | null; from: string | null }>('GET', `/v1/sui/links/${key}`),
  claimPrepare: (key: string, to: string) => call<{ id: string; txBytes: string }>('POST', `/v1/sui/links/${key}/claim`, { to }),
  claimSubmit: (key: string, id: string, signature: string) => call<{ digest: string; explorer: string; to: string }>('POST', `/v1/sui/links/${key}/claim/submit`, { id, signature }),
  submit: (id: string, publicKey: string, assertion: Record<string, string>) => call<{ digest: string; explorer: string }>('POST', '/v1/sui/submit', { id, publicKey, assertion }),
  swapQuote: (from: 'SUI' | 'USDC', amount: string, slippageBps: number) => call<{ amountOut: string; minOut: string; price: number; fee: string; feeBps: number; network: string }>('POST', '/v1/sui/swap/quote', { from, amount, slippageBps }),
  swapPrepare: (body: { publicKey: string; wallet: string; from: 'SUI' | 'USDC'; amount: string; minOut: string }) =>
    call<{ id: string | null; challenge: string | null; txBytes?: string; plan?: SuiPlan | null; fee?: { to: string; units: string }; blocked: boolean; preview: { title: string; summary: string; effects: { asset: string; delta: string }[]; risks: Risk[] } }>('POST', '/v1/sui/swap/prepare', { ...body, guard: true }).then((r) => ({ ...r, request: { kind: 'swap' as const, publicKey: body.publicKey, wallet: body.wallet, to: '', asset: body.from, amount: body.amount, minOut: body.minOut } as SuiRequest })),
  /** The wallet's shared Sui account (a multisig of its passkeys) and anything left at the old address. */
  home: (wallet: string, fresh = false) => {
    const hit = suiHomes.get(wallet)
    if (!fresh && hit && Date.now() - hit.at < 5_000) return hit.p
    const p = call<SuiHome>('GET', `/v1/stellar/accounts/${wallet}/sui`, undefined, true)
    p.catch(() => suiHomes.delete(wallet))
    suiHomes.set(wallet, { at: Date.now(), p })
    return p
  },
  /** Sends a prepared transfer to the wallet's phone to approve (it shows in the phone's approvals). */
  approve: (wallet: string, prepId: string) => call<{ id: string; expiresIn: number }>('POST', `/v1/stellar/accounts/${wallet}/sui/approvals`, { prepId }, true),
  /** Asks the wallet's guardians to move one asset out of an earlier address (after a recovery). */
  rescue: (wallet: string, from: string, asset: 'SUI' | 'USDC') => call<SuiRescue>('POST', `/v1/stellar/accounts/${wallet}/sui/rescues`, { from, asset }, true),
  getRescue: (id: string) => call<SuiRescue>('GET', `/v1/sui/rescues/${encodeURIComponent(id)}`),
  signRescue: (guardian: string, id: string, body: { publicKey: string; assertion: Record<string, string> }) => call<SuiRescue>('POST', `/v1/stellar/accounts/${guardian}/sui/rescues/${encodeURIComponent(id)}/sign`, body, true),
}

/**
 * On the phone: approves a computer's Sui transfer. The same check as signing here (what the
 * computer asked for against the bytes the server built), then this passkey signs and it is sent.
 */
export async function approveSuiPart(part: unknown) {
  const p = part as { id?: string; payload?: string; txBytes?: string; plan?: SuiPlan | null; sender?: string; request?: SuiRequest }
  if (!p?.id || !p.payload || !p.txBytes || !p.request) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
  const s = await signSuiTransfer({ challenge: p.payload, txBytes: p.txBytes, plan: p.plan, sender: p.sender, request: p.request })
  return sui.submit(p.id, s.publicKey, s.assertion)
}

/**
 * Signs a prepared Sui transfer with this device's passkey (Sui verifies the same WebAuthn assertion),
 * after checking here that the transaction is the transfer this device asked for (T-1). Coin types
 * are read from a public Sui node, not from Klyro's server.
 */
export async function signSuiTransfer(review: { challenge: string | null; txBytes?: string; plan?: SuiPlan | null; /** The address it leaves: checked here to be the wallet's. */ sender?: string; request: SuiRequest; fee?: { to: string; units: string } }) {
  const rec = myPasskey()
  if (!rec) throw new StellarError('This device has no fingerprint or face sign-in for Klyro.', 'no_passkey', 400)
  if (!review.challenge || !review.txBytes) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
  const { checkSuiAccount, checkSuiPrevious, isSuiAccountOf, suiAddressOf, suiAliasesOnChain } = await import('@klyro/sdk/verify/sui')
  const r = review.request
  const mine = fromB64(rec.publicKey)
  let sender = suiAddressOf(mine)
  let back = sender
  if (r.wallet) {
    // The account is computed here from the wallet's keys on a public Stellar node (not Klyro's server).
    const current = await suiCheck(async (rpcs) => checkSuiAccount({ wallet: r.wallet!, myPublicKey: mine, rpcs }))
    // The wallet's own address: what its keys make, or one it kept, which only those keys sign for (read from a public Sui node).
    // A recovery code named there too is fine when this device knows it.
    const isMine = async (a: string) => a.toLowerCase() === current.toLowerCase() || (await suiAliasCheck((network) => isSuiAccountOf(a, current, network, fetch, suiCodes(r.wallet!))))
    if (r.kind === 'keep') {
      if (!review.plan || !review.sender) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
      await suiCheck(async () => checkSuiPrevious({ plan: decodePlan(review.plan!), myPublicKey: mine, as: 'device' }))
      if (r.signer && r.signer.toLowerCase() !== current.toLowerCase()) throw new StellarError('This would give your Sui account to someone else. Nothing was signed.', 'payload_mismatch', 400)
      // A code this device never saw may only stay where Sui already takes it, not be added.
      if (r.code && !suiCodes(r.wallet).includes(r.code) && !(await suiAliasCheck((network) => suiAliasesOnChain(review.sender!, network)))?.includes(r.code)) throw new StellarError('This would add a recovery code this device does not know. Nothing was signed.', 'payload_mismatch', 400)
      sender = review.sender
    } else if (r.kind === 'unlink') {
      // The money comes back to this wallet's own Sui account, from the account that made the link (maybe an earlier one).
      back = r.to || current
      if (!(await isMine(back))) throw new StellarError('This would send the link’s money to someone else. Nothing was signed.', 'payload_mismatch', 400)
      sender = await earlierSender(review, mine)
    } else if (r.from === 'legacy') {
      if (!(await isMine(r.to))) throw new StellarError('This would move your Sui money somewhere other than your own Sui account. Nothing was signed.', 'payload_mismatch', 400)
      // An earlier multisig: its address is computed here from its keys, with this device one of them.
      if (review.plan) sender = await earlierSender(review, mine)
    } else {
      // Money leaving: it is enough that this wallet signs there, whoever else may.
      if (review.sender && !(await isMine(review.sender)) && !(await suiAliasCheck((network) => suiAliasesOnChain(review.sender!, network)))?.includes(current)) throw new StellarError('This would send from an account that is not yours. Nothing was signed.', 'payload_mismatch', 400)
      sender = review.sender ?? current
    }
  }
  const challenge = fromB64url(review.challenge)
  // The fee shown on the review (from prepare here, or from the request on a phone approving for a computer).
  const fee = review.fee ?? r.fee
  if (r.kind === 'swap') {
    const { checkSuiSwap } = await import('@klyro/sdk/verify/sui')
    const units = (v: string, places: number) => {
      const [w, f = ''] = v.split('.')
      return BigInt(w + f.padEnd(places, '0').slice(0, places))
    }
    const sold = r.asset === 'SUI' ? 9 : 6
    try {
      checkSuiSwap({ txBytes: fromB64(review.txBytes), challenge, sender, from: r.asset, amount: units(r.amount, sold), minOut: units(r.minOut!, r.asset === 'SUI' ? 6 : 9), fee: { to: fee!.to, amount: BigInt(fee!.units) } })
    } catch (e) {
      throw new StellarError((e as Error).message, 'payload_mismatch', 400)
    }
  } else if (r.kind === 'unlink') {
    const [{ checkSuiClaim }, cfg] = await Promise.all([import('@klyro/sdk/verify/sui'), sui.config()])
    try {
      checkSuiClaim({ txBytes: fromB64(review.txBytes), challenge, sender, link: r.link!, to: back, network: cfg.network as 'mainnet' | 'testnet', reclaim: true })
    } catch (e) {
      throw new StellarError((e as Error).message, 'payload_mismatch', 400)
    }
  } else if (r.kind === 'keep') {
    if (!fee) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
    // The only payment is the fee shown.
    await checkSuiBytes({ txBytes: review.txBytes, challenge, sender, to: fee.to, asset: r.asset, amount: BigInt(fee.units), alias: { signer: r.signer ?? null, code: r.code } })
  } else await checkSuiBytes({ txBytes: review.txBytes, challenge, sender, to: r.kind === 'link' ? r.link! : r.to, link: r.kind === 'link', asset: r.asset, amount: r.amount, ...(fee ? { fee: { to: fee.to, amount: BigInt(fee.units) } } : {}) })
  const a = await signChallenge(rec, challenge)
  return { publicKey: rec.publicKey, assertion: assertionWire(a) }
}

/** The Sui addresses of this wallet's recovery codes that this device made or was told, so the server cannot name another. */
const SUI_CODES = (wallet: string) => `klyro.suiCodes.${wallet}`
export const suiCodes = (wallet: string): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SUI_CODES(wallet)) ?? '[]') as string[]
  } catch {
    return []
  }
}
export const rememberSuiCode = (wallet: string, owner: string) => localStorage.setItem(SUI_CODES(wallet), JSON.stringify([...new Set([...suiCodes(wallet), owner])]))
/** `account` is what the wallet's keys on Stellar make now, read from a public node. */
export const isWalletSuiAccount = async (wallet: string, account: string) => {
  const { suiAccountOnChain } = await import('@klyro/sdk/verify/sui')
  return (await suiCheck((rpcs) => suiAccountOnChain(wallet, rpcs))).toLowerCase() === account.toLowerCase()
}

/** An earlier address of the wallet, from its keys (this device is one): their own account, or an address Sui takes that account's signature for. */
async function earlierSender(review: { plan?: SuiPlan | null; sender?: string }, mine: Uint8Array, as: 'device' | 'guardian' = 'device') {
  const { checkSuiPrevious, suiAliasesOnChain } = await import('@klyro/sdk/verify/sui')
  if (!review.plan) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
  const account = await suiCheck(async () => checkSuiPrevious({ plan: decodePlan(review.plan!), myPublicKey: mine, as }))
  if (!review.sender || review.sender.toLowerCase() === account.toLowerCase()) return account
  if (!(await suiAliasCheck((network) => suiAliasesOnChain(review.sender!, network)))?.includes(account)) throw new StellarError('The old address does not match its keys. Nothing was signed.', 'payload_mismatch', 400)
  return review.sender
}

/** Reads who signs for a Sui address from a public Sui node; a node that can't answer is a refusal to sign. */
async function suiAliasCheck<T>(f: (network: string) => Promise<T>): Promise<T> {
  const { network } = await sui.config()
  if (!network) throw new StellarError('Sui is not available right now.', 'unavailable', 503)
  return f(network).catch(() => {
    throw new StellarError('Sui could not be read to check your account. Nothing was signed. Try again in a moment.', 'sui_unavailable', 503)
  })
}

/**
 * As a guardian: sign a rescue of a friend's Sui money. Checked here: the money goes to the friend's
 * current account (computed from Stellar), out of an address this passkey guards (computed from its
 * keys), and the bytes move exactly that.
 */
export async function signSuiRescue(r: SuiRescue) {
  const rec = myPasskey()
  const me = myAddress()
  if (!rec || !me) throw new StellarError('This device has no fingerprint or face sign-in for Klyro.', 'no_passkey', 400)
  const { isSuiAccountOf, suiAccountOnChain } = await import('@klyro/sdk/verify/sui')
  const current = await suiCheck((rpcs) => suiAccountOnChain(r.ward, rpcs))
  if (r.to.toLowerCase() !== current.toLowerCase() && !(await suiAliasCheck((network) => isSuiAccountOf(r.to, current, network)))) throw new StellarError('This would move your friend’s money somewhere other than their own Sui account. Nothing was signed.', 'payload_mismatch', 400)
  const from = await earlierSender({ plan: r.plan, sender: r.from }, fromB64(rec.publicKey), 'guardian')
  const challenge = fromB64url(r.challenge)
  await checkSuiBytes({ txBytes: r.txBytes, challenge, sender: from, to: r.to, asset: r.asset, amount: r.amount })
  const a = await signChallenge(rec, challenge)
  return sui.signRescue(me, r.id, { publicKey: rec.publicKey, assertion: assertionWire(a) })
}

const decodePlan = (p: SuiPlan) => ({ devices: p.devices.map(fromB64), guardians: p.guardians.map(fromB64), threshold: p.threshold })

/** This wallet's Sui address, checked here against its passkeys on Stellar and Sui: a server can never name someone else's. Null when there is none. */
export async function mySuiAddress(): Promise<string | null> {
  const rec = myPasskey()
  const wallet = myAddress()
  if (!rec || !wallet || rec.kind === 'browser') return null
  const { checkSuiAccount, isSuiAccountOf } = await import('@klyro/sdk/verify/sui')
  const account = await suiCheck((rpcs) => checkSuiAccount({ wallet, myPublicKey: fromB64(rec.publicKey), rpcs }))
  // The address the wallet kept, when Klyro names one and Sui confirms only this account signs for it. Otherwise the account's own, just as safe.
  const kept = await sui.home(wallet).then((h) => h.address, () => null)
  return kept && (await suiAliasCheck((network) => isSuiAccountOf(kept, account, network)).catch(() => false)) ? kept : account
}

/** Runs a Sui account check against public Stellar nodes; a failure becomes a refusal to sign. */
async function suiCheck<T>(f: (rpcs: readonly string[]) => Promise<T>): Promise<T> {
  const [{ PUBLIC_STELLAR_RPC }, st] = await Promise.all([import('@klyro/sdk/verify/sui'), stellarConfig()])
  return f(PUBLIC_STELLAR_RPC[st.network === 'testnet' ? 'testnet' : 'mainnet']).catch((e: Error) => {
    throw new StellarError(e.message, 'payload_mismatch', 400)
  })
}

/** The bytes move exactly `amount` of `asset` from `sender` to `to`, and the challenge is theirs. */
export async function checkSuiBytes(c: { link?: boolean; alias?: { signer: string | null; code?: string | null }; txBytes: string; challenge: Uint8Array; sender: string; to: string; asset: 'SUI' | 'USDC'; amount: string | bigint; fee?: { to: string; amount: bigint } }) {
  const [{ checkSuiTransfer }, cfg] = await Promise.all([import('@klyro/sdk/verify/sui'), sui.config()])
  const network = cfg.network as 'devnet' | 'testnet' | 'mainnet' | undefined
  if (!network) throw new StellarError('Sui is not available right now.', 'unavailable', 503)
  const decimals = c.asset === 'SUI' ? 9 : 6
  const [w, f = ''] = typeof c.amount === 'bigint' ? ['0'] : c.amount.split('.')
  const amount = typeof c.amount === 'bigint' ? c.amount : BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
  await checkSuiTransfer({ txBytes: fromB64(c.txBytes), challenge: c.challenge, sender: c.sender, to: c.to, link: c.link, alias: c.alias, asset: c.asset, amount, network, ...(c.fee ? { fee: c.fee } : {}), objectTypes: (ids) => suiObjectTypes(network, ids) }).catch((e: Error) => {
    throw new StellarError(e.message, 'payload_mismatch', 400)
  })
}

/**
 * Object types from Mysten's public Sui GraphQL service: a source independent of Klyro's server.
 * (Public full nodes no longer answer JSON-RPC.) Keys are the ids in Sui's long form.
 */
async function suiObjectTypes(network: string, ids: string[]): Promise<Record<string, string>> {
  const r = await fetch(`https://graphql.${network}.sui.io/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: 'query($keys:[ObjectKey!]!){ multiGetObjects(keys:$keys){ address asMoveObject { contents { type { repr } } } } }',
      variables: { keys: ids.map((address) => ({ address })) },
    }),
    signal: AbortSignal.timeout(10_000),
  })
  const j = (await r.json()) as { data?: { multiGetObjects?: ({ address: string; asMoveObject?: { contents?: { type?: { repr?: string } } } } | null)[] } }
  return Object.fromEntries((j.data?.multiGetObjects ?? []).flatMap((o) => (o?.asMoveObject?.contents?.type?.repr ? [[o.address, o.asMoveObject.contents.type.repr]] : [])))
}

/** Klyro's fee address on mainnet, pinned in the app so a compromised server cannot name another. */
const MAINNET_FEE_COLLECTOR = 'GCPX2AGLVOZE3LLQMK2INQRB3TOFBXNY6F75MYGCWUPCNLESQOJ6WPPV'

/**
 * Checks on this device that a prepared Stellar payload authorizes exactly what this device asked
 * for (plus capped fees to Klyro), before any key signs it (T-1). Throws a StellarError otherwise.
 */
async function checkStellar(p: Prepared, request = p.request) {
  if (!p.payload || !p.entry || !request) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
  const [{ checkStellarPayload }, cfg] = await Promise.all([import('@klyro/sdk/verify/stellar'), stellarConfig()])
  if (!cfg.network) throw new StellarError('Stellar is not available right now.', 'unavailable', 503)
  // Mainnet's fee address is pinned in the app. Testnet takes it from the build, else from the server
  // (a payload made for testnet is worthless on mainnet, so a lie there gains nothing).
  const feeCollector = cfg.network === 'mainnet' ? MAINNET_FEE_COLLECTOR : ((import.meta.env.VITE_STELLAR_FEE_COLLECTOR as string | undefined) ?? cfg.paymaster ?? null)
  try {
    return checkStellarPayload({
      entry: p.entry,
      payload: fromB64url(p.payload),
      account: request.account,
      action: request.action as never,
      network: cfg.network,
      feeCollector,
      validUntil: p.validUntil,
      ...(cfg.network === 'testnet' && cfg.usdcIssuer ? { usdcIssuer: cfg.usdcIssuer } : {}),
    })
  } catch (e) {
    throw new StellarError((e as Error).message, 'payload_mismatch', 400)
  }
}

/**
 * Klyro's Starknet fee address on mainnet, pinned in the app. Empty until Klyro runs Starknet mainnet:
 * until then a mainnet Starknet payload is refused rather than checked against the server's word.
 */
const STARKNET_MAINNET_FEE_COLLECTOR = ''

/** Checks a prepared Starknet action against what this device asked for (T-1). Throws when it does not match. */
async function checkStarknet(p: Prepared, request = p.request) {
  if (!p.payload || !p.calls || !p.account || p.nonce === undefined || p.expiresAt === undefined || !request) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
  const [{ checkStarknetPayload }, cfg] = await Promise.all([import('@klyro/sdk/verify/starknet'), starknetConfig()])
  if (!cfg.enabled || !cfg.network) throw new StellarError('Starknet is not available right now.', 'unavailable', 503)
  // The account and nonce come from the server: both are inside the signed hash, so a wrong one only makes the signature useless.
  const feeCollector = cfg.network === 'mainnet' ? STARKNET_MAINNET_FEE_COLLECTOR : ((import.meta.env.VITE_STARKNET_FEE_COLLECTOR as string | undefined) ?? cfg.relayer ?? '')
  if (!feeCollector) throw new StellarError('This request cannot be checked on this device yet. Update Klyro and try again.', 'unverifiable', 400)
  const usdc = cfg.network === 'sepolia' ? cfg.tokens?.find((t) => t.symbol === 'USDC')?.contract : undefined
  try {
    return checkStarknetPayload({ calls: p.calls, payload: fromB64url(p.payload), account: p.account, network: cfg.network, nonce: p.nonce, expiresAt: p.expiresAt, action: request.action as never, feeCollector, ...(usdc ? { usdc } : {}) })
  } catch (e) {
    throw new StellarError((e as Error).message, 'payload_mismatch', 400)
  }
}

export type EvmAsset = 'native' | 'USDC' | 'USDT'
export interface EvmNetwork {
  id: string
  name: string
  chainId: number
  native: string
  usdc: string
  /** Tether's contract. Not sent where it isn't there, or by a server from before USDT. */
  usdt?: string
  explorer: string
  /** USDC can be sent from this network to your own Stellar account through Circle (no bridge fee). */
  toStellar?: boolean
  /** USDC there can be swapped to the network's own coin, in this wallet. */
  toNative?: boolean
  /** The person pays this network's fee with its own coin, whatever they send. Klyro takes nothing. */
  userGas?: boolean
}
/** The coins a wallet holds on this network, by what the server and the screen call them. */
export const evmCoins = (n: Pick<EvmNetwork, 'native' | 'usdt'>): { asset: EvmAsset; symbol: string }[] => [{ asset: 'USDC', symbol: 'USDC' }, ...(n.usdt ? [{ asset: 'USDT' as const, symbol: 'USDT' }] : []), { asset: 'native', symbol: n.native }]
export const evmAssetOf = (n: Pick<EvmNetwork, 'native' | 'usdt'>, symbol: string): EvmAsset => {
  const hit = evmCoins(n).find((c) => c.symbol === symbol)
  if (!hit) throw new StellarError(`${symbol} can't be sent from this network.`, 'unsupported', 400)
  return hit.asset
}
/** The bridge takes this very token. Optimism has two called USDT, and one sent for the other is lost. */
export const sameToken = (s: ReceiveSource, n: Pick<EvmNetwork, 'usdt'>) => s.symbol !== 'USDT' || (!!n.usdt && s.token?.toLowerCase() === n.usdt.toLowerCase())
export interface EvmPrepared {
  id: string | null
  challenge: string | null
  op?: Record<string, string>
  blocked: boolean
  preview: { title: string; summary: string; risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[]; fee: { amount: string; asset: string; usd: number }; /** Set where the person pays the network themselves: `fee` is then the most it can cost. `short`: what they must add first. */ gas?: { max: string; credit: string; short?: string; shortUsd?: number } }
  /** A swap to USDC on the network itself: what is burned to Stellar, its pool, and the least and likeliest USDC. */
  swap?: { minOut: string; tier: number; least: string; expected: string }
  /** USDC to the network's own coin: the least and likeliest amount. */
  toNative?: { minOut: string; expected: string }
}
export interface EvmBurn {
  id: string
  network: string
  amount: string
  from: { amount: string; asset: string } | null
  status: 'burning' | 'minting' | 'minted' | 'failed'
  burnTx: string
  mintTx: string | null
  received: string | null
  note: string | null
  createdAt: string
}

/** A claim link on an EVM network, with what a device needs to check a claim or a cancel itself. */
export interface EvmLinkInfo {
  network: string
  networkName: string
  chainId: number
  usdc: string
  /** The wallet that made it. */
  owner: string
  /** Links carry USDC or the network's coin. */
  asset: Exclude<EvmAsset, 'USDT'>
  symbol: string
  amount: string
  note: string | null
  state: 'open' | 'claimed' | 'cancelled' | 'unknown'
}
export type EvmLinkItem = EvmLinkInfo & { key: string; at: string }

export const evmLinks = {
  mine: (wallet: string) => call<{ items: EvmLinkItem[] }>('GET', `/v1/stellar/accounts/${wallet}/evm/links`, undefined, true),
  prepare: (wallet: string, body: { publicKey: string; network: string; key: string; asset: EvmLinkInfo['asset']; amount: string; note?: string }) => call<EvmPrepared>('POST', `/v1/stellar/accounts/${wallet}/evm/links`, body, true),
  cancel: (wallet: string, key: string, publicKey: string) => call<EvmPrepared>('POST', `/v1/stellar/accounts/${wallet}/evm/links/${key}/cancel`, { publicKey }, true),
  get: (key: string) => call<EvmLinkInfo & { from: string | null }>('GET', `/v1/evm/links/${key}`),
  claimPrepare: (key: string, to: string) => call<{ id: string; op: Record<string, string>; challenge: string }>('POST', `/v1/evm/links/${key}/claim`, { to }),
  claimSubmit: (key: string, id: string, signature: string) => call<{ hash: string; explorer: string; to: string; pending?: boolean }>('POST', `/v1/evm/links/${key}/claim/submit`, { id, signature }),
}

export const evmWallet = {
  config: () =>
    call<{ enabled: boolean; networks?: EvmNetwork[] }>('GET', '/v1/evm/wallet/config').then((c) => {
      setUserGas((c.networks ?? []).filter((n) => n.userGas).map((n) => n.id))
      return c
    }),
  home: (address: string) => call<{ address: string; networks: { id: string; name: string; deployed?: boolean; /** Its owners are the wallet's passkeys now; null while it is not deployed. */ inSync?: boolean | null; /** The recovery code's address there. */ recovery?: string | null; balances?: Record<string, string>; error?: string }[] }>('GET', `/v1/stellar/accounts/${address}/evm`, undefined, true),
  prepare: (body: { wallet: string; publicKey: string; network: string; to?: string; asset: EvmAsset; amount: string; burn?: { recipient: string }; toNative?: true }) => call<EvmPrepared>('POST', '/v1/evm/wallet/prepare', body),
  /** What USDC buys of the network's own coin there now. */
  swapQuote: (network: string, amount: string) => call<{ asset: string; amountOut: string; minOut: string }>('GET', `/v1/evm/wallet/swap/quote?network=${network}&amount=${amount}`),
  submit: (id: string, publicKey: string, assertion: Record<string, string>) => call<{ hash: string; explorer: string; pending?: boolean }>('POST', '/v1/evm/wallet/submit', { id, publicKey, assertion }),
  /** USDC sent here from an EVM wallet through Circle, and where each one is. */
  burns: (address: string) => call<{ items: EvmBurn[] }>('GET', `/v1/stellar/accounts/${address}/evm/burns`, undefined, true),
}

/** The wallet's passkeys, read from Stellar by this device, as the EVM wallet's owners (0x + x + y). */
export async function passkeyOwners(wallet: string): Promise<string[]> {
  const { walletPasskeysOnChain } = await import('@klyro/sdk/verify/sui')
  // The contract keeps 65-byte keys (04 ‖ x ‖ y).
  const rec = wallet === myAddress() ? myPasskey() : null
  return (await suiCheck((rpcs) => walletPasskeysOnChain(wallet, rpcs, undefined, rec ? fromB64(rec.publicKey) : undefined))).map((k) => `0x${bytesToHex(k.slice(-64))}`)
}

/** Takes a claim link's money back: checked here, then signed. It can only go to the wallet that made the link. */
export async function cancelEvmLink(wallet: string, l: EvmLinkItem) {
  const rec = myPasskey()
  if (!rec || rec.kind === 'browser') throw new StellarError('This device has no fingerprint or face sign-in for Klyro.', 'no_passkey', 400)
  const [p, { checkEvmLinkCancel }, owners] = await Promise.all([evmLinks.cancel(wallet, l.key, rec.publicKey), import('@klyro/sdk/verify/evm'), passkeyOwners(wallet)])
  if (!p.id || !p.challenge || !p.op) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
  try {
    checkEvmLinkCancel({ op: p.op, chainId: l.chainId, challenge: p.challenge, key: l.key, owner: l.owner, asset: l.asset, amount: l.amount, usdc: l.usdc, owners })
  } catch (e) {
    throw new StellarError((e as Error).message, 'payload_mismatch', 400)
  }
  const a = await signChallenge(rec, Uint8Array.from(p.challenge.slice(2).match(/../g)!, (h) => parseInt(h, 16)))
  return evmWallet.submit(p.id, rec.publicKey, assertionWire(a))
}

/** Whether the person pays the network themselves. The fee shown has to be in that network's coin, since that is what will be taken. */
export function ownGasOf(preview: Pick<EvmPrepared['preview'], 'fee' | 'gas'>, network: Pick<EvmNetwork, 'native'>) {
  if (preview.gas && preview.fee.asset !== network.native) throw new StellarError('The network fee shown is in the wrong coin. Nothing was signed.', 'payload_mismatch', 400)
  return !!preview.gas
}

/** Checks the operation on this device against what was asked and the passkeys on Stellar, then signs and sends it. */
/** `burn`: USDC to this wallet's own Stellar account through Circle. The recipient is this device's own account, never the server's word. */
export async function sendEvm(p: EvmPrepared, asked: { network: EvmNetwork; to?: string; asset: EvmAsset; amount: string; burn?: boolean; /** USDC to the network's own coin. */ toNative?: boolean; /** This wallet's address there, for a swap. */ from?: string; /** A claim link's key: the money must go to that link, which only this wallet can take back. */ link?: string }) {
  const rec = myPasskey()
  const wallet = myAddress()
  if (!rec || !wallet) throw new StellarError('This device has no fingerprint or face sign-in for Klyro.', 'no_passkey', 400)
  if (!p.id || !p.challenge || !p.op) throw new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)
  const ownGas = ownGasOf(p.preview, asked.network)
  const [{ checkEvmSend, evmLinkAddress, checkEvmBurn, checkEvmSwapBurn, checkEvmKyberSwap }, owners] = await Promise.all([import('@klyro/sdk/verify/evm'), passkeyOwners(wallet)])
  try {
    if (asked.toNative) {
      if (!p.toNative || !asked.from) throw new Error('This swap cannot be checked on this device. Nothing was signed.')
      checkEvmKyberSwap({ op: p.op, chainId: asked.network.chainId, challenge: p.challenge, amount: asked.amount, minOut: p.toNative.minOut, fee: p.preview.fee.amount, sender: asked.from, owners })
    } else if (asked.burn && asked.asset === 'native') {
      if (!p.swap || !asked.from) throw new Error('This swap cannot be checked on this device. Nothing was signed.')
      checkEvmSwapBurn({ op: p.op, chainId: asked.network.chainId, challenge: p.challenge, swap: asked.amount, amount: p.swap.minOut, tier: p.swap.tier, recipient: wallet, sender: asked.from, fee: p.preview.fee.amount, native: asked.network.native, owners })
    } else if (asked.burn) checkEvmBurn({ op: p.op, chainId: asked.network.chainId, challenge: p.challenge, amount: asked.amount, recipient: wallet, fee: p.preview.fee.amount, owners })
    else checkEvmSend({ op: p.op, chainId: asked.network.chainId, challenge: p.challenge, to: asked.link ? evmLinkAddress(asked.link, p.op.sender!) : asked.to!, asset: asked.asset, amount: asked.amount, native: asked.network.native, usdc: asked.network.usdc, fee: p.preview.fee.amount, ownGas, owners })
  } catch (e) {
    throw new StellarError((e as Error).message, 'payload_mismatch', 400)
  }
  const bytes = Uint8Array.from(p.challenge.slice(2).match(/../g)!, (h) => parseInt(h, 16))
  const a = await signChallenge(rec, bytes)
  return evmWallet.submit(p.id, rec.publicKey, assertionWire(a))
}

export const evm = {
  account: (publicKey: string) =>
    call<{ wallet: string; canSend: boolean; networks: { network: string; name: string; address?: string; deployed?: boolean; balances?: Record<string, string>; explorer?: string; error?: string }[] }>('GET', `/v1/evm/account?publicKey=${encodeURIComponent(publicKey)}`),
}

/* ---------------------------------------------------------------- identity and chains (M-2, M-3) */

export type Capability = 'derive' | 'deploy' | 'send' | 'simulate' | 'sponsor' | 'tokens' | 'multi_device' | 'recovery' | 'limits' | 'allowlist' | 'lock' | 'sessions' | 'batch' | 'joint_sign'
/** Where a rule holds: the account itself, only Klyro's servers, or nowhere. */
export type Enforced = 'onchain' | 'relayer' | 'none'
export interface ChainProfile {
  chain: string
  network: string
  name: string
  controller: 'native_passkey' | 'programmable_passkey' | 'passkey_assisted' | 'watch_only'
  capabilities: Partial<Record<Capability, Enforced>>
  verified: Partial<Record<Capability, 'live' | 'testnet' | 'local' | 'unverified'>>
  pqSigning: 'none' | 'hybrid' | 'native'
  enabled: boolean
  pausedReason: string | null
}
export type AccountStatus = 'derived' | 'registered' | 'active' | 'suspended' | 'unavailable'
export interface ChainAccount {
  chain: string
  network: string
  address: string
  controller: ChainProfile['controller']
  status: AccountStatus
  deployedAt: string | null
  keys: { active: number; revoked: number }
  available: boolean
  lastError: string | null
}
export interface MyAccounts {
  identity: { id: string; status: string; createdAt: string }
  passkeys: { publicKey: string; alg: number; credentialId: string | null; label: string; status: 'active' | 'revoked'; addedAt: string; revokedAt: string | null; lastUsedAt: string | null }[]
  accounts: ChainAccount[]
}

export const chainProfiles = {
  list: () => call<{ chains: ChainProfile[] }>('GET', '/v1/chains'),
}
/** The signed-in person's identity and every chain account (needs the server sign-in). */
export const identity = {
  accounts: () => call<MyAccounts>('GET', '/v1/me/accounts', undefined, true),
}

export interface SolanaToken {
  mint: string
  symbol: string
  name: string
  image: string | null
  coinId: string | null
  pool: string | null
  amount: number
  usd: number
  value: number
  change24h: number | null
  thin: boolean
}
export interface SolanaPortfolio {
  address: string
  tokens: SolanaToken[]
  totalUsd: number
  dayChangeUsd: number
  unpriced: number
}

export interface SellCheck {
  paperUsd: number
  estimateUsd: number
  verdict: 'sellable' | 'risky' | 'worthless'
  warnings: string[]
  liquidityUsd: number
  volume24hUsd: number
  ageDays: number | null
  top10Pct: number | null
  holders: number | null
  checked: boolean
}

/** Every market-data answer says where it came from, when, and whether it is the last good copy because the provider failed. */
export interface MdAnswer<T> {
  data: T
  source: string
  at: string
  stale: boolean
}
export interface MdRow {
  coinId: string
  symbol: string
  name: string
  image: string | null
  rank: number | null
  priceUsd: string | null
  change1h: number | null
  change24h: number | null
  change7d: number | null
  change30d: number | null
  marketCapUsd: string | null
  volume24hUsd: string | null
  high24hUsd: string | null
  low24hUsd: string | null
}
export interface MdTrending {
  coinId: string
  symbol: string
  name: string
  image: string | null
  rank: number | null
  priceUsd: string | null
}
export interface MdDetails {
  coinId: string
  name: string
  symbol: string
  image: string | null
  description: string
  rank: number | null
  priceUsd: string | null
  marketCapUsd: string | null
  fullyDilutedUsd: string | null
  volume24hUsd: string | null
  circulatingSupply: string | null
  totalSupply: string | null
  maxSupply: string | null
  ath: { usd: string; at: string; changePct: number | null } | null
  atl: { usd: string; at: string; changePct: number | null } | null
  performance: { h1: number | null; h24: number | null; d7: number | null; d30: number | null; y1: number | null }
  links: { homepage: string | null; whitepaper: string | null; explorers: string[]; subreddit: string | null }
}
export type MdPeriod = '1h' | '24h' | '7d' | '30d' | '90d' | '1y' | 'all'
export interface MdAsset {
  id: string
  network: string
  address: string
  name: string
  symbol: string
  decimals: number
  isNative: boolean
  kind: string
  coingeckoId: string | null
  issuer: string | null
  verification: 'verified' | 'unverified' | 'unsupported'
  providers: { coingecko: boolean; geckoterminal: boolean }
}
export const marketData = {
  assets: (network?: string) => call<{ data: MdAsset[] }>('GET', `/v1/assets?limit=100${network ? `&network=${encodeURIComponent(network)}` : ''}`),
  asset: (id: string) => call<{ asset: MdAsset; details: MdAnswer<MdDetails> }>('GET', `/v1/assets/${encodeURIComponent(id)}`),
  listings: (page = 1, order: 'market_cap_desc' | 'volume_desc' = 'market_cap_desc') => call<MdAnswer<MdRow[]>>('GET', `/v1/market/listings?page=${page}&perPage=50&order=${order}`),
  trending: () => call<MdAnswer<MdTrending[]>>('GET', '/v1/market/trending'),
  movers: (kind: 'gainers' | 'losers') => call<MdAnswer<MdRow[]>>('GET', `/v1/market/${kind}?limit=20`),
  coin: (id: string) => call<MdAnswer<MdDetails>>('GET', `/v1/market/coins/${encodeURIComponent(id)}`),
  history: (id: string, period: MdPeriod) => call<MdAnswer<{ points: { t: number; p: string }[] }>>('GET', `/v1/market/coins/${encodeURIComponent(id)}/history?period=${period}`),
}

export const market = {
  prices: (ids: string[]) => call<Record<string, { usd: number; usd_24h_change?: number }>>('GET', `/v1/market/prices?ids=${ids.join(',')}`),
  history: (id: string, days = 30) => call<{ id: string; prices: [number, number][] }>('GET', `/v1/market/history/${id}?days=${days}`),
  search: (q: string) => call<{ coins: { id: string; name: string; symbol: string; rank: number | null; thumb: string; verified: boolean }[] }>('GET', `/v1/market/search?q=${encodeURIComponent(q)}`),
  balances: (chain: ChainId | 'evm', address: string) => call<{ holdings: { symbol: string; amount: number; coingeckoId: string; network?: string }[]; unavailable: string[] }>('GET', `/v1/market/balances?chain=${chain}&address=${encodeURIComponent(address)}`),
  solana: (address: string) => call<SolanaPortfolio>('GET', `/v1/market/solana?address=${address}`),
  solanaHistory: (pool: string, mint: string) => call<{ prices: [number, number][] }>('GET', `/v1/market/solana/history?pool=${pool}&mint=${mint}`),
  sellCheck: (mint: string, amount: number) => call<SellCheck>('GET', `/v1/market/solana/sell-check?mint=${mint}&amount=${amount}`),
  health: () => call<{ chains: { chain: ChainId; ok: boolean; latencyMs: number; degraded?: boolean; error?: string }[] }>('GET', '/v1/market/chains/health'),
  /** Today's market price of a dollar in naira. */
  ngn: () => call<{ rate: number; source: string }>('GET', '/v1/market/ngn'),
  /** Daily market price of a dollar in naira. */
  ngnHistory: (days = 30) => call<{ prices: [number, number][] }>('GET', `/v1/market/ngn/history?days=${days}`),
}

/* ---------------------------------------------------------------- invites */

const REF = 'klyro.ref'
/** Keeps ?ref= from an invite link until this device creates its wallet. */
export function captureInvite() {
  try {
    const r = new URLSearchParams(location.search).get('ref')?.trim()
    if (r && /^@?[a-zA-Z0-9_]{3,20}$|^G[A-Z2-7]{55}$/.test(r)) localStorage.setItem(REF, r)
  } catch {
    /* ignore */
  }
}
export const inviteRef = () => {
  try {
    return localStorage.getItem(REF)
  } catch {
    return null
  }
}
/** The link that credits this wallet when a friend joins with it. */
export const inviteLink = (address: string, name?: string | null) => `${location.origin}/app?ref=${name ? name : address}`

/* ---------------------------------------------------------------- account and sign-in */

export type DisputeReason = 'not_received' | 'wrong_amount' | 'wrong_recipient' | 'not_me' | 'refund_missing' | 'other'
export interface Dispute {
  id: string
  txHash: string
  reason: DisputeReason
  details: string
  status: 'open' | 'resolved' | 'declined'
  answer: string | null
  createdAt: string
  answeredAt: string | null
}
export const myAddress = () => getState().stellar?.address ?? null
/**
 * The passkey that signs for the Stellar account on this device. A browser key (PIN) can't sign for a
 * Stellar wallet, so it's skipped: an older PIN account on a computer falls through to a real passkey.
 */
export const myPasskey = () => {
  const own = getState().account?.passkey
  return (own && own.kind !== 'browser' ? own : getState().stellarPasskey) ?? null
}

/** Finds (or creates, paid by Klyro) the Stellar account for this wallet's passkey. One at a time per passkey. */
const connecting = new Map<string, Promise<string>>()
/** `app`: the Klyro Connect app the person came through, kept with a wallet made now. */
export function connectStellar(rec: PasskeyRecord, app?: string): Promise<string> {
  const k = rec.publicKey
  const p = connecting.get(k) ?? connectStellarOnce(rec, app).finally(() => connecting.delete(k))
  connecting.set(k, p)
  return p
}
async function connectStellarOnce(rec: PasskeyRecord, app?: string) {
  if (rec.kind === 'browser') throw new StellarError(`Your Klyro wallet needs fingerprint or face sign-in (or a security key), not a PIN. Open ${location.origin}/app on your phone, sign in and confirm with Face ID or your fingerprint.`, 'passkey_required', 400)
  const found = await stellar.lookup(rec.publicKey)
  const address = found.exists ? found.address : (await stellar.create(rec.publicKey, rec.credentialId, rec.label || 'First device', inviteRef() ?? undefined, app)).address
  setState((s) => ({ ...s, stellar: { address, createdAt: Date.now() } }))
  return address
}

export const assertionWire = (a: Awaited<ReturnType<typeof signChallenge>>) => ({
  credentialId: a.credentialId,
  authenticatorData: toB64url(a.authenticatorData),
  clientDataJSON: toB64url(a.clientDataJSON),
  signature: toB64url(a.signatureDer),
})

/** A server session for an account (from a synced passkey or from the phone): becomes this device's wallet. */
export interface StellarSession {
  token: string
  address: string
  publicKey: string
  credentialId: string
  label: string
}
export function adoptStellarSession(v: StellarSession) {
  writeToken(v.token, v.address)
  const known = getState().registry[v.credentialId]
  const [address, bump] = deriveSmartAccount(fromB64(v.publicKey))
  const acct: Account = known ?? {
    passkey: { kind: 'webauthn', credentialId: v.credentialId, publicKey: v.publicKey, publicKeySpki: '', rpId: location.hostname, label: v.label || 'Synced sign-in', createdAt: Date.now(), signCount: 0 },
    address,
    bump,
    vault: deriveVault(address)[0],
  }
  setState((s) => ({ ...s, account: acct, registry: { ...s.registry, [acct.passkey.credentialId]: acct }, stellar: { address: v.address, createdAt: Date.now() } }))
  markUnlocked()
  return { acct, known: !!known }
}

/** Signing a computer in from a phone: the computer opens a request, the phone approves it. */
export const handoff = {
  start: () => call<{ id: string; expiresIn: number }>('POST', '/v1/stellar/handoff', {}),
  poll: (id: string) => call<({ status: 'approved' } & StellarSession) | { status: 'pending' | 'expired' }>('GET', `/v1/stellar/handoff/${encodeURIComponent(id)}`),
  info: (id: string) => call<{ status: 'pending' | 'approved' | 'expired'; device?: string; requestedAt?: string }>('GET', `/v1/stellar/handoff/${encodeURIComponent(id)}/info`),
  /** Approves from this phone after a fresh passkey confirmation. */
  async approve(id: string) {
    const rec = myPasskey()
    if (!rec) throw new StellarError('Sign in on this phone first.', 'no_account', 400)
    const address = myAddress() ?? (await connectStellar(rec))
    clearToken() // always ask for the fingerprint or face sign-in again: this hands out a session
    await ensureSignedIn()
    return call<{ approved: boolean; device: string }>('POST', `/v1/stellar/accounts/${address}/handoff/${encodeURIComponent(id)}/approve`, { publicKey: rec.publicKey }, true)
  },
}

/** What a passkey signs to sign in: sha256(KLYRO_LOGIN_V1 || nonce), computed here, never the server's raw value (T-1). */
function signInChallenge(nonce: string | undefined) {
  if (!nonce) throw new StellarError('Sign-in is unavailable: update Klyro and try again.', 'unsupported', 400)
  return loginChallenge(fromB64url(nonce))
}

/**
 * Sign-in with any passkey on this device, without knowing the account first: for a passkey made
 * on another browser or device and synced here. Signs in to the server and links the account.
 */
export async function signInWithAnyPasskey() {
  type Session = { token: string; address: string; publicKey: string; credentialId: string; label: string }
  let v!: Session
  await alsoMakeWallets(null, async (ask) => {
    v = await discoverOnce(ask)
    return { wallet: v.address, credentialId: v.credentialId }
  })
  return v

  async function discoverOnce(ask?: PrfAsk) {
    const ch = await call<{ id: string; nonce?: string }>('POST', '/v1/stellar/auth/discover', {})
    const assertion = await discoverAssertion(signInChallenge(ch.nonce), ask)
    const v = await call<Session>('POST', '/v1/stellar/auth/discover/verify', { id: ch.id, assertion, device: deviceId() })
    setState((s) => ({ ...s, stellar: { address: v.address, createdAt: Date.now() } }))
    writeToken(v.token, v.address)
    return v
  }
}

/**
 * Signing in from the phone instead, on a computer with no built-in passkey (the passkey is on
 * the phone): AppShell's PhoneConfirmHost shows the QR code and resolves once the phone approves.
 */
let phoneConfirm: (() => Promise<void>) | null = null
let confirming: Promise<void> | null = null
export function setPhoneConfirm(f: () => Promise<void>) {
  phoneConfirm = f
  return () => {
    if (phoneConfirm === f) phoneConfirm = null
  }
}
const noBuiltInPasskey = () => capabilities().then((c) => !c.webauthn || !c.platform, () => false)

/** A server sign-in for the private routes (timeline, recurring): one passkey prompt, then 30 days from the last use. */
export async function ensureSignedIn() {
  if (!readToken()) await confirmFresh()
}

/** A passkey check now, even with a live sign-in (a change that needs one). The old sign-in works until the new one replaces it. */
export async function confirmFresh() {
  const rec = myPasskey()
  const address = myAddress()
  if (!rec || !address) throw new StellarError('Sign in to Klyro first.', 'no_account', 400)
  // This computer can't show the passkey: approve from the phone, once for every card that asked.
  if (phoneConfirm && rec.kind !== 'browser' && (await noBuiltInPasskey())) {
    confirming ??= phoneConfirm().finally(() => (confirming = null))
    return confirming
  }
  await alsoMakeWallets(address, async (ask) => {
    const ch = await call<{ id: string; nonce?: string }>('POST', '/v1/stellar/auth/challenge', { address })
    const a = await signChallenge(rec, signInChallenge(ch.nonce), undefined, undefined, ask)
    const v = await call<{ token: string }>('POST', '/v1/stellar/auth/verify', { id: ch.id, publicKey: rec.publicKey, assertion: assertionWire(a), device: deviceId() })
    writeToken(v.token, address)
    return { wallet: address, credentialId: rec.credentialId }
  })
}

/** Saves the face this wallet picked (0: back to the default), for everyone who sees it. */
export async function saveAvatar(variant: number) {
  const address = myAddress()
  if (!address) throw new StellarError('Sign in to Klyro first.', 'no_account', 400)
  await ensureSignedIn()
  return call<{ variant: number }>('PUT', `/v1/stellar/accounts/${address}/avatar`, { variant }, true)
}

/** A fresh server sign-in even when this tab has a token: the unlock prompt, so unlocking also signs in. */
export async function signInFresh() {
  clearToken()
  await ensureSignedIn()
}

/** Signs a prepared action with this device's passkey and submits it. */
export async function signAndSubmit(p: Prepared, rec: PasskeyRecord) {
  return (await signPrepared(p, rec))()
}

/** Signs with the passkey now; the returned function submits it (so a payment can wait for an undo window). */
export async function signPrepared(p: Prepared, rec: PasskeyRecord, network: Network = 'stellar'): Promise<() => Promise<Sent>> {
  if (!p.id || !p.payload) throw new StellarError('This action was blocked.', 'blocked', 400)
  await (network === 'starknet' ? checkStarknet(p) : checkStellar(p))
  const a = await signChallenge(rec, fromB64url(p.payload))
  return () => (network === 'starknet' ? starknet.submit : stellar.submit)(p.id!, rec.publicKey, assertionWire(a))
}

/* ---------------------------------------------------------------- Starknet, inside the same wallet */

/**
 * Every Klyro wallet also has an account on Starknet, made from the same passkey. The app treats it
 * as part of the one wallet: balances add up, a 0x… recipient is paid from it, and protections are
 * set on both. The server API has the same shape as Stellar's (prepare, then the passkey signs the
 * payload, then submit), so the review sheet serves both.
 */
export type Network = 'stellar' | 'starknet'
/** A Starknet address (0x and up to 64 hex digits). A 0x address of 40 hex digits is Ethereum, not this. */
export const isStarknetAddress = (s: string) => /^0x[0-9a-fA-F]{1,64}$/.test(s.trim()) && s.trim().length !== 42
export interface StarknetConfig {
  enabled: boolean
  network?: 'sepolia' | 'mainnet'
  relayer?: string
  tokens?: { symbol: string; name: string; contract: string; decimals: number }[]
  sponsoredPerDay?: number
  explorer?: string
}
export interface StarknetState extends AccountState {
  network: string
  explorer: string
  nonce: string
  classHash: string | null
}
let snConfig: Promise<StarknetConfig> | null = null
export const starknetConfig = () =>
  (snConfig ??= call<StarknetConfig>('GET', '/v1/starknet/config').catch((): StarknetConfig => {
    snConfig = null
    return { enabled: false }
  }))
export const starknet = {
  state: (wallet: string) => call<StarknetState>('GET', `/v1/starknet/wallets/${wallet}`),
  incoming: (wallet: string) => call<{ items: { asset: string; from: string; amount: string; at: string | null; tx: string; explorer: string }[] }>('GET', `/v1/starknet/wallets/${wallet}/incoming`),
  timeline: (wallet: string, kind?: string) => call<{ items: TimelineItem[] }>('GET', `/v1/starknet/wallets/${wallet}/timeline?limit=100${kind ? `&kind=${kind}` : ''}`, undefined, true),
  prepare: (wallet: string, action: StellarAction, feeMode: FeeMode = 'auto', publicKey?: string) =>
    call<Prepared>('POST', '/v1/starknet/prepare', { wallet, action, feeMode, ...(publicKey ? { publicKey } : {}) }).then((r) => ({ ...r, request: { account: wallet, action } })),
  submit: (id: string, publicKey: string, assertion: Record<string, string>) => call<Sent>('POST', '/v1/starknet/submit', { id, publicKey, assertion }),
}

/**
 * One passkey confirmation for every account of the wallet: each network prepares its own part, the
 * server combines their hashes into one challenge, and one assertion is submitted to all of them.
 */
export interface JointResult {
  network: Network
  ok: boolean
  result?: Sent
  error?: string
}
export const walletJoint = {
  prepare: (parts: { network: Network; id: string }[]) => call<JointPrepared>('POST', '/v1/wallet/joint', { parts }),
  submit: (id: string, publicKey: string, assertion: Record<string, string>) => call<{ results: JointResult[] }>('POST', '/v1/wallet/joint/submit', { id, publicKey, assertion }),
}
export interface JointPrepared {
  id: string
  payload: string
  parts?: { network: Network; id: string }[]
  hashes?: string[]
}
/**
 * Signs a joint challenge once with the passkey; the returned function submits it to every network.
 * Checked here first: the challenge is sha256(KLYRO_JOINT_V1 || hashes), and every hash is the payload
 * of one of `parts`, each checked like any payload on its network (T-1).
 */
export async function signJoint(joint: JointPrepared, rec: PasskeyRecord, parts: Prepared[]): Promise<() => Promise<JointResult[]>> {
  // Every part of the challenge must be here and check out: nothing in it is signed unseen.
  if (!joint.parts?.length || !joint.hashes || joint.hashes.length !== joint.parts.length) throw new StellarError('This change cannot be checked on this device. Confirm it from the device that started it.', 'unverifiable', 400)
  const enc = new TextEncoder().encode('KLYRO_JOINT_V1')
  const hashes = joint.hashes.map(fromB64url)
  const msg = new Uint8Array(enc.length + 32 * hashes.length)
  msg.set(enc)
  hashes.forEach((h, i) => msg.set(h, enc.length + 32 * i))
  if (toB64url(sha256(msg)) !== joint.payload.replace(/=+$/, '')) throw new StellarError('This request does not match what you asked for. Nothing was signed.', 'payload_mismatch', 400)
  for (const [k, part] of joint.parts.entries()) {
    const p = parts.find((x) => x.id === part.id)
    if (!p?.payload || p.payload.replace(/=+$/, '') !== joint.hashes[k]!.replace(/=+$/, '')) throw new StellarError('This change cannot be checked on this device. Confirm it from the device that started it.', 'unverifiable', 400)
    await (part.network === 'starknet' ? checkStarknet(p) : checkStellar(p))
  }
  const a = await signChallenge(rec, fromB64url(joint.payload))
  return async () => (await walletJoint.submit(joint.id, rec.publicKey, assertionWire(a))).results
}

/*
 * A wallet PIN or tap to pay is one session key for the whole wallet. Its Stellar key is Ed25519; its
 * Starknet key (Stark curve) is derived from the same secret, so one setup covers both accounts and
 * nothing more is stored.
 */
export function starkSessionKey(seed: Uint8Array) {
  const privateKey = grindKey(bytesToHex(sha256(new Uint8Array([...utf8ToBytes('KLYRO_SN_SESSION'), ...seed]))))
  return { privateKey, publicKey: getStarkKey(privateKey) }
}
/** The Starknet form of a session action (same allowance, the derived key); null for XLM, which is Stellar only. */
export function starknetSessionAction(a: StellarAction, seed: Uint8Array): StellarAction | null {
  const key = starkSessionKey(seed).publicKey
  if (a.type === 'create_session') return a.asset === 'XLM' ? null : { ...a, sessionKey: key, recipient: a.recipient && isStarknetAddress(a.recipient) ? a.recipient : null }
  if (a.type === 'revoke_session') return { ...a, sessionKey: key }
  return null
}
/** Pays a 0x… recipient with the wallet's session key (PIN, tap to pay): signs the account's session hash. */
export async function payStarknetWithSession(wallet: string, seed: Uint8Array, to: string, amount: string): Promise<Sent> {
  const k = starkSessionKey(seed)
  const h = await call<{ hash: string; expiresAt: number }>('POST', '/v1/starknet/session-hash', { wallet, sessionKey: k.publicKey, to, amount })
  const sig = starkSign(h.hash, k.privateKey)
  return call<Sent>('POST', '/v1/starknet/submit-session', { wallet, sessionKey: k.publicKey, to, amount, expiresAt: h.expiresAt, r: '0x' + sig.r.toString(16), s: '0x' + sig.s.toString(16) })
}

/** What the wallet's Starknet session (`starkKey`) can still pay, in whole tokens, and its token. */
export async function starknetSessionLeft(wallet: string, starkKey: string, to: string, amount: string) {
  const h = await call<{ left: string; asset: string }>('POST', '/v1/starknet/session-hash', { wallet, sessionKey: starkKey, to, amount })
  return { left: Number(h.left), asset: h.asset }
}

/** Recovering a whole wallet (every network) with guardians. */
export interface RecoveryPart {
  guardians: string[]
  threshold: number
  timelockSecs: number
  newKey: string | null
  approvals: string[]
  executableAt: number
}
export interface WalletRecovery {
  wallet: string
  starknet: string | null
  pending: { publicKey: string; at: number } | null
  networks: { stellar: RecoveryPart | null; starknet: RecoveryPart | null }
}
/** Whether two base64 P-256 keys are the same one: devices keep 33 bytes, the account contract 65. */
export const samePasskey = (a: string | null | undefined, b: string) => !!a && bytesToHex(fromB64(a).slice(1, 33)) === bytesToHex(fromB64(b).slice(1, 33))

export const walletRecovery = {
  /** Each wallet's Starknet account (null when the address is not a Klyro wallet). */
  accounts: (wallets: string[]) => call<{ items: { wallet: string; klyro: boolean; starknet: string | null }[] }>('GET', `/v1/wallet/accounts?wallets=${encodeURIComponent(wallets.join(','))}`),
  start: (wallet: string, publicKey: string, credentialId: string) => call<WalletRecovery>('POST', '/v1/wallet/recovery', { wallet, publicKey, credentialId }),
  /** `key`: the device asking, so another person's request does not hide it. */
  get: (wallet: string, key?: string) => call<WalletRecovery>('GET', `/v1/wallet/recovery/${wallet}${key ? `?key=${encodeURIComponent(key)}` : ''}`),
  execute: (wallet: string) => call<WalletRecovery & { done: string[]; errors: Record<string, string> }>('POST', `/v1/wallet/recovery/${wallet}/execute`, {}),
}

/**
 * One balance across networks: USDC on the wallet's other account is moved over (through 1Click)
 * when a payment needs more than its own network holds.
 */
export interface WalletMove {
  id: string
  from: Network
  to: Network
  asset: string
  amountIn: string
  amountOut: string
  status: string
  error: string | null
}
export const walletMoves = {
  info: () => call<{ available: boolean; reason: string | null }>('GET', '/v1/wallet/moves'),
  quote: (wallet: string, to: Network, amount: string) => call<{ move: WalletMove; timeEstimateSecs: number | null; network: Network; action: StellarAction }>('POST', `/v1/wallet/accounts/${wallet}/moves`, { to, amount }, true),
  deposit: (wallet: string, id: string, txHash: string) => call<WalletMove>('POST', `/v1/wallet/accounts/${wallet}/moves/${id}/deposit`, { txHash }, true),
  get: (wallet: string, id: string) => call<WalletMove>('GET', `/v1/wallet/accounts/${wallet}/moves/${id}`, undefined, true),
}
/**
 * How much USDC must move to `network` before paying `amount` there: null when it already holds
 * enough, or when the other account can't cover the difference (the payment then reports the shortfall).
 */
export async function usdcShortfall(wallet: string, network: Network, amount: string): Promise<string | null> {
  if (!(await starknetConfig()).enabled) return null
  const [st, sn] = await Promise.all([stellar.state(wallet).catch(() => null), starknet.state(wallet).catch(() => null)])
  const here = Number((network === 'starknet' ? sn : st)?.balances.USDC ?? 0)
  const there = Number((network === 'starknet' ? st : sn)?.balances.USDC ?? 0)
  const need = Number(amount) - here
  if (!(need > 0)) return null
  // A little extra covers rounding and a USDC network fee on the payment itself.
  const ask = Math.ceil((need + 0.05) * 100) / 100
  return there >= ask * 1.02 ? ask.toFixed(2) : null
}

/** Swaps of STRK, ETH and USDC in the wallet (through AVNU, on the wallet's Starknet account). */
export const starknetSwap = {
  quote: (wallet: string, from: string, to: string, amount: string) =>
    call<{ quoteId: string; from: string; to: string; amount: string; out: string; minOut: string; fee: { asset: string; amount: string } | null }>('GET', `/v1/starknet/swap/quote?wallet=${wallet}&from=${from}&to=${to}&amount=${amount}`),
}

/** Which part of the wallet an action runs on: a 0x… counterparty means Starknet. */
export function networkOf(a: StellarAction): Network {
  const to = a.type === 'transfer' ? a.to : a.type === 'batch' ? a.transfers[0]?.to : a.type === 'approve' ? a.spender : a.type === 'allow' || a.type === 'disallow' ? a.address : a.type === 'set_recovery' ? a.guardians[0] : a.type === 'set_limit' || a.type === 'remove_limit' ? (a.asset === 'STRK' || a.asset === 'ETH' ? '0x' : '') : ''
  return to && to.startsWith('0x') ? 'starknet' : 'stellar'
}

/** Two balance lists as one: amounts of the same asset add up (USDC on both networks is one USDC). */
export function mergeBalances(...lists: (Record<string, string> | undefined | null)[]): Record<string, string> | undefined {
  const have = lists.filter((l): l is Record<string, string> => !!l)
  if (!have.length) return undefined
  const out: Record<string, string> = {}
  for (const l of have) for (const [k, v] of Object.entries(l)) out[k] = addDecimal(out[k] ?? '0', v)
  return out
}
/** Adds two decimal strings exactly (up to 18 places). */
function addDecimal(a: string, b: string) {
  const units = (s: string) => {
    const [w, f = ''] = s.split('.')
    return BigInt(w || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18))
  }
  const t = units(a) + units(b)
  const w = t / 10n ** 18n
  const f = (t % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '')
  return f ? `${w}.${f}` : `${w}`
}

/* ---------------------------------------------------------------- keys */

/** A fresh Ed25519 session key as Stellar strkeys (G... public, S... secret). */
export function newStellarSessionKey() {
  const secret = ed25519.utils.randomSecretKey()
  const out = { publicKey: strkey(6 << 3, ed25519.getPublicKey(secret)), secret: strkey(18 << 3, secret) }
  secret.fill(0)
  return out
}
export { isStellarAddress }
/** The M address for a G account and a numeric memo. Klyro pays exchanges this way: smart-account transfers cannot carry a memo. */
export function muxedAddress(g: string, id: string) {
  if (!/^\d{1,20}$/.test(id) || BigInt(id) >= 2n ** 64n) throw new Error('not a 64-bit ID')
  const key = strkeyDecode(g).slice(1)
  const n = BigInt(id)
  const idBytes = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(56 - 8 * i)) & 0xffn))
  return strkey(12 << 3, new Uint8Array([...key, ...idBytes]))
}

/* ---------------------------------------------------------------- chains and parsing */

export type ChainId = 'stellar' | 'solana' | 'ethereum' | 'base' | 'starknet' | 'sui' | 'bitcoin' | 'bnb' | 'tron' | 'arbitrum' | 'polygon' | 'optimism' | 'avalanche' | 'aptos' | 'monad' | 'injective'
/** EVM networks: one 0x address works on all of them. */
export const EVM_CHAINS: ChainId[] = ['ethereum', 'base', 'monad', 'bnb', 'arbitrum', 'polygon', 'optimism', 'avalanche']
export const CHAINS: Record<ChainId, { name: string; why: string }> = {
  stellar: { name: 'Stellar', why: 'Your Klyro account: fingerprint or face payments, limits and lock, fees paid by Klyro.' },
  solana: { name: 'Solana', why: 'Fast, low-cost transfers, swaps and app sessions.' },
  ethereum: { name: 'Ethereum', why: 'DeFi, stablecoins and smart accounts.' },
  base: { name: 'Base', why: 'Low-fee Ethereum layer 2 with USDC.' },
  starknet: { name: 'Starknet', why: 'Native account abstraction and the Cairo ecosystem.' },
  sui: { name: 'Sui', why: 'Object-based assets, games and Move apps.' },
  bitcoin: { name: 'Bitcoin', why: 'BTC balance, buy and send. The key is made on your phone from your fingerprint or face; Klyro holds no Bitcoin keys.' },
  bnb: { name: 'BNB Chain', why: 'Watch only: BNB and Binance-Peg USDC and USDT (bridged by Binance, not issued by Circle or Tether).' },
  tron: { name: 'Tron', why: 'Watch only: TRX and USDT, the stablecoin most used on Tron.' },
  arbitrum: { name: 'Arbitrum', why: 'Watch only: ETH and native USDC on Arbitrum One.' },
  monad: { name: 'Monad', why: 'MON and native USDC on Monad, on the same 0x address as Ethereum and Base.' },
  polygon: { name: 'Polygon', why: 'Watch only: POL and native USDC on Polygon PoS.' },
  optimism: { name: 'Optimism', why: 'Watch only: ETH and native USDC on OP Mainnet.' },
  avalanche: { name: 'Avalanche', why: 'Watch only: AVAX and native USDC on the C-Chain.' },
  aptos: { name: 'Aptos', why: 'Watch only: APT and native USDC.' },
  injective: { name: 'Injective', why: 'Send USDC there from your balance.' },
}

/** Which chains an address could belong to, from its format alone. */
export function detectChains(a: string): ChainId[] {
  const s = a.trim()
  if (/^[GC][A-Z2-7]{55}$/.test(s) || /^M[A-Z2-7]{68}$/.test(s)) return ['stellar']
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return EVM_CHAINS
  if (/^0x[0-9a-fA-F]{64}$/.test(s)) return ['sui', 'starknet', 'aptos']
  if (/^0x[0-9a-fA-F]{1,63}$/.test(s)) return ['starknet', 'aptos']
  if (/^(bc1|BC1)[02-9ac-hj-np-zAC-HJ-NP-Z]{8,87}$/.test(s)) return ['bitcoin']
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s)) return ['tron']
  if (evmFromInj(s)) return ['injective']
  const out: ChainId[] = []
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s)) out.push('bitcoin')
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) out.push('solana')
  return out
}

export interface PayTarget {
  to: string
  asset?: Asset
  amount?: string
  memo?: string
  requestId?: string
}

/** The Klyro ID in a payment link (/pay/victor, /pay/@victor), or null. A payment request's id is always 12 characters. */
export function payLinkName(s: string): string | null {
  const m = /\/pay\/(@?)([a-z0-9_]{3,20})\/?(?:[?#].*)?$/i.exec(s.trim())
  return m && (m[1] || m[2]!.length !== 12) ? m[2]!.toLowerCase() : null
}

/**
 * Reads what a QR code or pasted text asks for: a Klyro pay link (/pay/<id>), a SEP-7
 * web+stellar:pay URI, or a bare Stellar address. Anything else is reported with the chain it
 * looks like, so the user is warned before sending to the wrong network.
 */
export function parsePayment(raw: string): { ok: true; target: PayTarget } | { ok: false; reason: string } {
  const s = raw.trim()
  const link = /\/pay\/([A-Za-z0-9_-]{6,40})(?:[?#].*)?$/.exec(s)
  if (link) return { ok: true, target: { to: '', requestId: link[1] } }
  if (/^web\+stellar:pay\?/i.test(s)) {
    const q = new URLSearchParams(s.slice(s.indexOf('?') + 1))
    const to = q.get('destination') ?? ''
    if (!isStellarAddress(to)) return { ok: false, reason: 'The payment request has no valid Stellar destination.' }
    const code = (q.get('asset_code') ?? 'XLM').toUpperCase()
    if (code !== 'XLM' && code !== 'USDC') return { ok: false, reason: `Klyro can pay in XLM or USDC, not ${code}.` }
    // A memo usually routes the deposit at an exchange. Only a numeric ID can go on-chain from a Klyro account (as an M address).
    const memo = q.get('memo')
    if (memo) {
      const type = (q.get('memo_type') ?? 'MEMO_TEXT').toUpperCase()
      if (type !== 'MEMO_ID' || !to.startsWith('G') || !/^\d{1,20}$/.test(memo)) return { ok: false, reason: 'This payment needs a text or hash memo, which a Klyro account cannot send. Ask the receiver for an M address or a numeric memo ID.' }
      return { ok: true, target: { to: muxedAddress(to, memo), asset: code as Asset, amount: q.get('amount') ?? undefined } }
    }
    return { ok: true, target: { to, asset: code as Asset, amount: q.get('amount') ?? undefined } }
  }
  if (isStellarAddress(s)) return { ok: true, target: { to: s } }
  // Klyro sends on Starknet too, from the same wallet.
  if (isStarknetAddress(s)) return { ok: true, target: { to: s.toLowerCase() } }
  const other = detectChains(s).filter((c) => c !== 'stellar' && c !== 'starknet')
  if (other.length) return { ok: false, reason: `That looks like a ${other.map((c) => CHAINS[c].name).join(' or ')} address. Klyro can't send there; sending to it would lose the funds.` }
  if (/^[GC][A-Z2-7]{55}$/.test(s)) return { ok: false, reason: 'That Stellar address has a typo (its checksum does not match).' }
  return { ok: false, reason: 'Not a payment code Klyro understands.' }
}

export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a)
/** The wallet's Gno address, the same on every device. Klyro never holds its key. */
export const gnoWallet = {
  get: (wallet: string) => call<{ address: string | null }>('GET', `/v1/stellar/accounts/${wallet}/gno`, undefined, true),
  register: (wallet: string, address: string) => call<{ address: string }>('PUT', `/v1/stellar/accounts/${wallet}/gno`, { address }, true),
}

/** Klyro's Gno gas station: a little GNOT, once for each wallet, so it can pay its first fees. */
export const gnoGas = {
  config: () => call<{ enabled: boolean; amount: number; below: number }>('GET', '/v1/gno/gas'),
  status: (wallet: string) => call<{ available: boolean }>('GET', `/v1/stellar/accounts/${wallet}/gno/gas`, undefined, true),
  get: (wallet: string, address: string) => call<{ hash: string; amount: number }>('POST', `/v1/stellar/accounts/${wallet}/gno/gas`, { address }, true),
}

export interface GnoBridgeTransfer {
  id: string
  gnoTx: string
  status: 'sending' | 'bridging' | 'arrived' | 'failed'
  messageId: string | null
  recipient: string | null
  amount: string | null
  fee: string | null
  error: string | null
  createdAt: string
  arrivedAt: string | null
}
/** GNOT sent to Solana over Gno's bridge: Klyro's switch, and the sends it follows for this wallet. */
export const gnoBridge = {
  config: () => call<{ enabled: boolean }>('GET', '/v1/gno/bridge'),
  list: (wallet: string) => call<{ items: GnoBridgeTransfer[] }>('GET', `/v1/stellar/accounts/${wallet}/gno/bridge`, undefined, true),
  record: (wallet: string, hash: string) => call<{ items: GnoBridgeTransfer[] }>('POST', `/v1/stellar/accounts/${wallet}/gno/bridge`, { hash }, true),
}

export interface GnoArrival {
  id: string
  status: 'signing' | 'bridging' | 'arrived' | 'expired' | 'attention'
  sender: string
  recipient: string
  amount: string
  messageId: string | null
  error: string | null
}
/** GNOT from a Solana wallet to Gno over Gno's bridge. The server builds and follows it; the Solana wallet signs it. */
export const gnoArrivals = {
  quote: (sender: string) => call<{ held: string; fee: string; open: boolean }>('GET', `/v1/gno/bridge/arrivals/quote/${sender}`),
  prepare: (wallet: string, i: { sender: string; recipient: string; ugnot: string }) => call<{ transfer: GnoArrival; tx: string; fee: string }>('POST', `/v1/stellar/accounts/${wallet}/gno/arrivals`, i, true),
  list: (wallet: string) => call<{ items: GnoArrival[] }>('GET', `/v1/stellar/accounts/${wallet}/gno/arrivals`, undefined, true),
}

/** GNOT on Gno.land to USDC on Solana. `blocks` says what stands in the way; `swap` is null when nothing trades GNOT. */
export interface GnoSwapQuote {
  ready: boolean
  blocks: { code: string; message: string }[]
  ugnot: string
  bridge: { paused: boolean; fee: number; minimum: number; maximum: number }
  swap: { out: string; minOut: string; priceImpact: number; via: string[] } | null
  slippageBps: number
  expiresAt: string
}
export interface GnoSwap {
  id: string
  state: 'gno_submitted' | 'bridge_processing' | 'solana_received' | 'solana_swap_pending' | 'completed' | 'failed' | 'refund_pending' | 'refunded'
  gnoTx: string
  messageId: string | null
  recipient: string | null
  ugnot: string | null
  solanaTx: string | null
  usdc: string | null
  error: string | null
}
export const gnoSwap = {
  quote: (ugnot: number, slippageBps: number) => call<GnoSwapQuote>('GET', `/v1/gno/swap/quote?ugnot=${ugnot}&slippageBps=${slippageBps}`),
  list: (wallet: string) => call<{ items: GnoSwap[] }>('GET', `/v1/stellar/accounts/${wallet}/gno/swaps`, undefined, true),
  start: (wallet: string, hash: string) => call<{ items: GnoSwap[] }>('POST', `/v1/stellar/accounts/${wallet}/gno/swaps`, { hash }, true),
  swap: (wallet: string, id: string, slippageBps: number) => call<{ tx: string; wallet: string; out: string; minOut: string; priceImpact: number }>('POST', `/v1/stellar/accounts/${wallet}/gno/swaps/${id}/solana`, { slippageBps }, true),
  back: (wallet: string, id: string) => call<{ tx: string; wallet: string; recipient: string; ugnot: string; fee: string }>('POST', `/v1/stellar/accounts/${wallet}/gno/swaps/${id}/return`, {}, true),
}

export type GnoDeskConfig = { enabled: false } | { enabled: true; price: null; reason: string } | { enabled: true; price: number; spreadBps: number; address: string; minUsdc: string; buyMaxUsdc: string; sellMaxUsdc: string }
export interface GnoOrder {
  id: string
  side: 'buy' | 'sell'
  usdc: string
  gnot: string
  ugnot: string
  status: 'awaiting' | 'confirming' | 'paid' | 'received' | 'sending' | 'refunding' | 'returning' | 'done' | 'refunded' | 'returned' | 'cancelled' | 'expired' | 'failed' | 'attention'
  error: string | null
  expiresAt: string
  createdAt: string
}
/** Buying and selling GNOT with Klyro, from its own stock, at a price fixed for five minutes. */
export const gnoDesk = {
  config: () => call<GnoDeskConfig>('GET', '/v1/gno/desk'),
  list: (wallet: string) => call<{ items: GnoOrder[] }>('GET', `/v1/stellar/accounts/${wallet}/gno/orders`, undefined, true),
  order: (wallet: string, i: { side: 'buy' | 'sell'; amount: string; gnoAddress: string }) =>
    call<{ order: GnoOrder; requestId?: string; action?: StellarAction; deposit?: { address: string; ugnot: string; memo: string } }>('POST', `/v1/stellar/accounts/${wallet}/gno/orders`, i, true),
  deposited: (wallet: string, id: string, hash: string) => call<GnoOrder>('POST', `/v1/stellar/accounts/${wallet}/gno/orders/${id}/deposit`, { hash }, true),
  cancel: (wallet: string, id: string) => call<GnoOrder>('POST', `/v1/stellar/accounts/${wallet}/gno/orders/${id}/cancel`, {}, true),
}

export const COINGECKO: Record<string, string> = { XLM: 'stellar', USDC: 'usd-coin', USDT: 'tether', SOL: 'solana', ETH: 'ethereum', STRK: 'starknet', SUI: 'sui', BNB: 'binancecoin', POL: 'polygon-ecosystem-token', AVAX: 'avalanche-2', BTC: 'bitcoin', TRX: 'tron', APT: 'aptos', MON: 'monad', GNOT: 'gno-land', INJ: 'injective-protocol' }

/** The raw 32 bytes of an Ed25519 secret strkey (S…). */
export const secretBytes = (s: string) => strkeyDecode(s).slice(1)
/** The G… public key of an S… session secret. */
export const sessionPublicKey = (secret: string) => strkey(6 << 3, ed25519.getPublicKey(secretBytes(secret)))

/** Signs a prepared payment with a session key (a computer's wallet PIN) and submits it. */
export async function submitWithSession(p: Prepared, sessionKey: string, secret: Uint8Array) {
  return (await signWithSession(p, sessionKey, secret))()
}

/** Signs with a session key now, after checking the payload on this device (T-1); the returned function submits it. */
export async function signWithSession(p: Prepared, sessionKey: string, secret: Uint8Array): Promise<() => Promise<Sent>> {
  if (!p.id || !p.payload) throw new StellarError('This action was blocked.', 'blocked', 400)
  await checkStellar(p)
  const signature = ed25519.sign(fromB64url(p.payload), secret)
  return () => call<Sent>('POST', '/v1/stellar/submit-session', { id: p.id, sessionKey, signature: toB64url(signature) })
}

export interface ApprovalRequest {
  status: 'pending' | 'approved' | 'declined' | 'failed' | 'expired'
  /** Which network signs it, or `joint`: one challenge for every account of the wallet. */
  kind?: 'stellar' | 'starknet' | 'joint'
  jointId?: string | null
  device?: string
  preview?: Preview | null
  prepId?: string
  payload?: string
  /** Stellar: what the computer asked for and the authorization entry, checked on the phone before signing. */
  validUntil?: number
  action?: StellarAction | null
  entry?: string | null
  /** Every part the approval covers, with what was built for it, so the phone checks each before signing. */
  parts?: { network: Network; id: string; payload: string; action: StellarAction; entry?: string; validUntil?: number; account?: string; calls?: Prepared['calls']; nonce?: string; expiresAt?: number }[] | null
  hashes?: string[] | null
  result?: Sent | null
  error?: string | null
}
/** Payments a computer asks the phone to approve. */
export const approvals = {
  create: (address: string, prepId: string, o: { network?: Network; joint?: string } = {}) => call<{ id: string; expiresIn: number }>('POST', `/v1/stellar/accounts/${address}/approvals`, { prepId, ...o }, true),
  list: (address: string) => call<{ items: { id: string; device: string; at: string; preview: Preview | null }[] }>('GET', `/v1/stellar/accounts/${address}/approvals`, undefined, true),
  get: (address: string, id: string) => call<ApprovalRequest>('GET', `/v1/stellar/accounts/${address}/approvals/${encodeURIComponent(id)}`, undefined, true),
  decline: (address: string, id: string) => call<{ status: string }>('POST', `/v1/stellar/accounts/${address}/approvals/${encodeURIComponent(id)}/decline`, {}, true),
}
/** Approval notifications for this browser (Web Push). */
export const push = {
  key: () => call<{ key: string | null }>('GET', '/v1/stellar/push/key'),
  save: (address: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) => call<{ ok: true }>('PUT', `/v1/stellar/accounts/${address}/push`, sub, true),
  remove: (address: string, endpoint: string) => call<{ ok: true }>('DELETE', `/v1/stellar/accounts/${address}/push`, { endpoint }, true),
}
/** Whether this tab holds a server sign-in, so background checks never prompt for the passkey. */
export const signedInHere = () => !!readToken()
/** A session key's live state on the contract (what a wallet PIN can still spend). */
export const sessionState = (address: string, key: string) =>
  call<{ limit: string; spent: string; asset: string; expiresAt: number; recipient: string | null }>('GET', `/v1/stellar/accounts/${address}/sessions/${key}`)

/** Where to receive from exchanges and other wallets: the shared G address and this wallet's memo. */
export interface DepositInfo {
  address: string
  memo: string
  muxed: string
}
const depositKey = (address: string) => `klyro.deposit.${address}`
/** The deposit details seen before on this device (a wallet's memo never changes), without asking the server. */
export function cachedDeposit(address: string | null): DepositInfo | null {
  if (!address) return null
  try {
    return JSON.parse(localStorage.getItem(depositKey(address)) ?? 'null')
  } catch {
    return null
  }
}
export async function depositInfo(address: string) {
  const d = await call<DepositInfo>('GET', `/v1/stellar/accounts/${address}/deposit`, undefined, true)
  localStorage.setItem(depositKey(address), JSON.stringify(d))
  return d
}
/** SEP-7 link an exchange-style wallet can scan: pay the deposit address with this wallet's memo. */
export const depositUri = (d: DepositInfo) => `web+stellar:pay?destination=${d.address}&memo=${d.memo}&memo_type=MEMO_ID`

/* ---------------------------------------------------------------- developer access */

export interface AccessRequest {
  id: string
  name: string
  company: string
  email: string
  website: string | null
  useCase: string
  volume: string | null
  status: 'pending' | 'approved' | 'rejected' | 'redeemed'
  note: string | null
  createdAt: string
  reviewedAt: string | null
  redeemedAt: string | null
}

/** Deleting a Klyro account: what still blocks it, then the deletion itself (signed in). */
/** Something the wallet holds, and on which network (each is sent out to its own address). */
export interface Holding {
  network: Network
  asset: string
  amount: string
  from: string
}
export const closeAccount = {
  check: (address: string) => call<{ ok: boolean; why: string[]; left: Record<string, string>; holdings?: Holding[] }>('GET', `/v1/stellar/accounts/${address}/close`, undefined, true),
  remove: (address: string) => call<{ deleted: true }>('DELETE', `/v1/stellar/accounts/${address}`, undefined, true),
}

/** Applying for developer access (public) and unlocking the console with an invite code (signed in). */
export const developer = {
  apply: (b: { name: string; company: string; email: string; website?: string; useCase: string; volume?: string }) => call<{ id: string; status: string }>('POST', '/v1/connect/access-requests', b),
  status: (address: string) => call<{ approved: boolean; company: string | null; since: string | null }>('GET', `/v1/stellar/accounts/${address}/developer`, undefined, true),
  redeem: (address: string, code: string) => call<{ approved: boolean; company?: string }>('POST', `/v1/stellar/accounts/${address}/developer`, { code }, true),
  billing: (address: string) => call<DevBilling>('GET', `/v1/stellar/accounts/${address}/developer/billing`, undefined, true),
}
export interface DevBilling {
  pricing: Pricing & { nairaInFeeBps: number; nairaOutFeeBps: number }
  apps: { id: string; name: string; callsThisMonth: number; transactionsThisMonth: number }[]
}

/** Hours when only a set dollar total can leave the wallet. `startMin` and `endMin` are minutes of the day in `tz`. */
export interface NightSettings {
  on: boolean
  startMin: number
  endMin: number
  tz: string
  limitUsd: string
}
/** A payment put off to the morning: a note, sent only when its owner approves it. */
export interface HeldPayment {
  id: string
  asset: 'XLM' | 'USDC'
  to: string
  amount: string
  status: 'waiting' | 'ready'
  releaseAt: string
}
export interface NightGuard {
  settings: NightSettings | null
  pending: (NightSettings & { at: string }) | null
  tonight: { endsAt: string; spentUsd: string } | null
  held: HeldPayment[]
}
const nightPath = (address: string | null | undefined) => `/v1/stellar/accounts/${address}/night-guard`
export const nightGuard = {
  get: (address: string) => call<NightGuard>('GET', nightPath(address), undefined, true),
  set: (address: string, s: NightSettings) => call<NightGuard>('PUT', nightPath(address), { on: s.on, startMin: s.startMin, endMin: s.endMin, tz: s.tz, limitUsd: s.limitUsd }, true),
  hold: (p: { asset: 'XLM' | 'USDC'; to: string; amount: string }) => call<HeldPayment>('POST', `${nightPath(myAddress())}/held`, p, true),
  cancel: (id: string) => call<{ ok: true }>('DELETE', `${nightPath(myAddress())}/held/${id}`, undefined, true),
}
