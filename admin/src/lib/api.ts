import type { Role } from './roles'
/**
 * Klyro Admin API. Staff sign in with a 6-digit code sent to their email; the session token lives
 * in this browser for 12 hours (the server ends it then, or on sign out).
 */
const BASE = (import.meta.env.VITE_KLYRO_API ?? '/api').replace(/\/$/, '')
const KEY = 'klyro.admin.session'

export interface Session {
  token: string
  email: string
  until: number
}
export const session = (): Session | null => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null
    return s && s.until > Date.now() ? s : null
  } catch {
    return null
  }
}
const listeners = new Set<() => void>()
export const onSession = (f: () => void) => (listeners.add(f), () => void listeners.delete(f))
export const setSession = (s: Session | null) => {
  if (s) localStorage.setItem(KEY, JSON.stringify(s))
  else localStorage.removeItem(KEY)
  listeners.forEach((f) => f())
}

export class ApiError extends Error {
  code: string
  status: number
  constructor(message: string, code: string, status: number) {
    super(message)
    this.code = code
    this.status = status
  }
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const s = session()
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(s ? { authorization: `Bearer ${s.token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null)
  if (!res) throw new ApiError('Could not reach the Klyro server. It may be waking up: try again in a moment.', 'unreachable', 0)
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && s && !path.startsWith('/v1/admin/login')) setSession(null)
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, data.code ?? 'error', res.status)
  return data as T
}

export type Row = Record<string, unknown>
export interface ResourceInfo {
  key: string
  label: string
  group: string
  columns: string[]
  filters: string[]
  address: string | null
  time: string | null
}
export interface Page {
  items: Row[]
  total: number
  limit: number
  offset: number
}
export interface Overview {
  network: string | null
  counts: { wallets: number; wallets7d: number; developers: number; apps: number }
  attention: Record<string, number>
  accounts: Record<string, { address: string; exists: boolean | null; xlm: string | null; usdc: string | null } | null>
  thresholds: { paymasterMinXlm: number }
}
export type Series = { day: string; n: number; v?: string }[]
export interface Stats {
  days: number
  wallets: Series
  transfers: Series
  onramp: Series
  cashout: Series
  payments: Series
}
export interface BrowseParams {
  q?: string
  address?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
  sort?: 'asc' | 'desc'
  filters?: Record<string, string>
}

const qs = (p: BrowseParams) => {
  const u = new URLSearchParams()
  for (const k of ['q', 'address', 'from', 'to', 'limit', 'offset', 'sort'] as const) if (p[k] !== undefined && p[k] !== '') u.set(k, String(p[k]))
  for (const [k, v] of Object.entries(p.filters ?? {})) if (v) u.set(`f.${k}`, v)
  return u.toString()
}

/** A compliance alert, as the list shows it. */
export interface AmlAlert {
  id: string
  kind: string
  status: 'open' | 'review' | 'cleared' | 'reported'
  blocks: boolean
  address: string | null
  app_id: string | null
  customer_ref: string | null
  summary: string
  due_at: string
  created_at: string
  closed_at: string | null
}
export interface ClosedRecord {
  address: string
  closedAt: string
  deleteAfter: string
  record: Record<string, unknown>
}

export const api = {
  login: (email: string) => call<{ ok: true }>('POST', '/v1/admin/login', { email }),
  verify: (email: string, code: string) => call<{ token: string; email: string; expiresIn: number }>('POST', '/v1/admin/login/verify', { email, code }),
  logout: () => call<{ ok: true }>('POST', '/v1/admin/logout', {}),
  me: () => call<{ staff: true; email: string; role: Role }>('GET', '/v1/admin/me'),
  catalog: () => call<{ resources: ResourceInfo[] }>('GET', '/v1/admin/catalog'),
  browse: (key: string, p: BrowseParams) => call<Page>('GET', `/v1/admin/browse/${key}?${qs(p)}`),
  facets: (key: string) => call<Record<string, { value: string | null; n: number }[]>>('GET', `/v1/admin/facets/${key}`),
  user: (address: string) => call<{ account: Row; counts: Record<string, number>; holdings?: Holding[] | null }>('GET', `/v1/admin/users/${address}`),
  overview: () => call<Overview>('GET', '/v1/admin/overview'),
  stats: (days: number) => call<Stats>('GET', `/v1/admin/stats?days=${days}`),
  analytics: () =>
    call<{
      active: Series
      cohorts: { week: string; size: number; kept: Record<string, number> }[]
      funnel: { wallets: number; received: number; sent: number }
      assets: { asset: string; n: number; total: string }[]
      bills: { status: string; n: number }[]
    }>('GET', '/v1/admin/analytics'),
  system: () => call<{ db: Row; redis: Row; tables: { name: string; rows: string }[]; migrations: { name: string; applied_at: string }[]; config: Record<string, unknown> }>('GET', '/v1/admin/system'),
  staff: () => call<{ items: { email: string; fixed: boolean; addedBy: string | null; addedAt: string | null; role: Role }[] }>('GET', '/v1/admin/staff'),
  addStaff: (email: string, role: Role) => call<{ ok: true }>('POST', '/v1/admin/staff', { email, role }),
  notes: (address: string) => call<{ items: { id: string; note: string; author: string; createdAt: string }[]; lock: { reason: string; by: string; at: string } | null }>('GET', `/v1/admin/users/${address}/notes`),
  addNote: (address: string, note: string) => call<{ ok: true }>('POST', `/v1/admin/users/${address}/notes`, { note }),
  setLock: (address: string, locked: boolean, reason: string) => call<{ ok: true }>('POST', `/v1/admin/users/${address}/lock`, { locked, reason }),
  transactions: (q: Record<string, string | number>) => call<{ items: Tx[]; total: number; totals: { state: Tx['state']; n: number; usdc: string }[] }>('GET', `/v1/admin/transactions?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '').map(([k, v]) => [k, String(v)]))}`),
  transaction: (type: string, id: string) =>
    call<{ summary: Tx; record: Row; related: { type: string; id: string; state: Tx['state']; at: string }[]; disputes: { id: string; status: string }[] }>('GET', `/v1/admin/transactions/${type}/${encodeURIComponent(id)}`),
  linkedAccounts: (address: string) => call<{ items: { chain: string; network: string; address: string }[] }>('GET', `/v1/admin/users/${address}/accounts`),
  holdings: () => call<{ items: { wallet: string; chain: string; address: string; assets: { asset: string; amount: string }[]; error?: string }[] }>('GET', '/v1/admin/treasury/holdings'),
  earnings: (days: number) =>
    call<{ days: number; totals: { asset: string; all: string; period: string }[]; sources: { source: string; asset: string; total: string; n: number }[]; series: { day: string; usdc: string; xlm: string }[]; history: { at: string; source: string; asset: string; amount: string; tx: string | null }[] }>('GET', `/v1/admin/treasury/earnings?days=${days}`),
  stellarUpkeep: () =>
    call<{ at: null } | { at: string; rent: { name: string; daysLeft: number | null; renewed?: string }[]; paymaster: { address: string; xlm: string; usdc: string; lowXlm: boolean; lowUsdc: boolean } }>('GET', '/v1/admin/treasury/stellar-upkeep'),
  evmGas: () =>
    call<
      | { enabled: false }
      | { enabled: true; owner: string; paymaster: string; relayer: string; networks: ({ id: string; name: string; chainId: number; symbol: string; explorer: string; deployed: boolean; deposit: string; relayer: string; keep: string; withdrawable: string; note: string | null } | { id: string; name: string; error: string })[] }
    >('GET', '/v1/admin/treasury/evm-gas'),
  treasuryActivity: () => call<{ items: { account: string; at: string; dir: 'in' | 'out'; asset: string; amount: string; other: string; txHash: string }[]; errors: string[] }>('GET', '/v1/admin/treasury/activity'),
  caseOf: (id: string) =>
    call<{
      dispute: { assignee: string | null; priority: string; created_at: string; answered_at: string | null; answered_by: string | null; answer: string | null }
      notes: { id: string; note: string; author: string; created_at: string }[]
      history: { title: string; status: string; at: string }[]
      others: { id: string; status: string; reason: string; created_at: string }[]
      staff: string[]
    }>('GET', `/v1/admin/disputes/${id}/case`),
  triage: (id: string, b: { assignee?: string | null; priority?: string }) => call<{ ok: true }>('POST', `/v1/admin/disputes/${id}/triage`, b),
  caseNote: (id: string, note: string) => call<{ ok: true }>('POST', `/v1/admin/disputes/${id}/notes`, { note }),
  amlAlerts: (status: string, offset: number) => call<{ on: boolean; items: AmlAlert[]; counts: { waiting: number; cleared: number; reported: number }; lists: { id: string; name: string; entries: number; loadedAt: string | null; error: string | null }[] }>('GET', `/v1/admin/aml/alerts?status=${status}&offset=${offset}`),
  amlAlert: (id: string) =>
    call<{
      alert: AmlAlert & { detail: Record<string, unknown> }
      person: { first_name: string; last_name: string; email: string; phone: string } | null
      notes: { note: string; author: string; created_at: string }[]
      others: { id: string; kind: string; status: string }[]
      closed: { id: string; closed_at: string }[]
      draft: string
    }>('GET', `/v1/admin/aml/alerts/${id}`),
  amlNote: (id: string, note: string) => call<{ ok: true }>('POST', `/v1/admin/aml/alerts/${id}/notes`, { note }),
  amlDecide: (id: string, b: { status: string; note: string; reference?: string }) => call<{ ok: true }>('POST', `/v1/admin/aml/alerts/${id}/decide`, b),
  amlPaste: (text: string) => call<{ entries: number; people: number }>('POST', '/v1/admin/aml/lists/nigeria', { text }),
  amlClosed: (address: string) => call<{ items: { id: string; closed_at: string; delete_after: string }[] }>('GET', `/v1/admin/aml/closed?address=${encodeURIComponent(address)}`),
  amlOpenClosed: (id: string, reason: string) => call<ClosedRecord>('POST', `/v1/admin/aml/closed/${id}/open`, { reason }),
  recoveries: () => call<{ enabled: boolean; items: RecentRecovery[] }>('GET', '/v1/admin/recoveries'),
  findAccounts: (q: string) => call<{ enabled: boolean; items: RecoverAccount[] }>('GET', `/v1/admin/recoveries?q=${encodeURIComponent(q)}`),
  recoveryPasskey: () => call<{ ready: boolean }>('GET', '/v1/admin/recovery-passkey'),
  approveStart: (address: string, code: string, reason: string) => call<Approval>('POST', `/v1/admin/recoveries/${address}/approve/start`, { code, reason }),
  approve: (address: string, id: string, assertion: Assertion) => call<{ ok: true; readyAt: number | null }>('POST', `/v1/admin/recoveries/${address}/approve`, { id, assertion }),
  recoveryLink: (address: string) => call<{ ok: true; to: string }>('POST', `/v1/admin/recoveries/${address}/link`, {}),
  chainList: () => call<{ items: string[] }>('GET', '/v1/admin/chains'),
  customerBalance: (app: string, customer: string) => call<CustomerBalance>('GET', `/v1/admin/developers/customer-balance?${new URLSearchParams({ app, customer })}`),
  balance: (address: string) => call<Holding>('GET', `/v1/admin/balance/${address}`),
  developers: () => call<{ items: Developer[] }>('GET', '/v1/admin/developers'),
  logs: (q: Record<string, string | number>) => call<{ items: LogRow[] }>('GET', `/v1/admin/logs?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '').map(([k, v]) => [k, String(v)]))}`),
  logStats: () => call<{ requests: number; client_errors: number; server_errors: number; security: number; p50: number; p95: number; openErrors: number; series: { hour: string; requests: number; errors: number }[] }>('GET', '/v1/admin/logs/stats'),
  errorGroups: (status: string) => call<{ items: ErrorGroup[] }>('GET', `/v1/admin/errors?status=${status}`),
  errorGroup: (id: string) => call<{ stack: string | null; occurrences: { id: string; at: string; request_id: string | null; method: string | null; path: string | null }[] }>('GET', `/v1/admin/errors/${id}`),
  setErrorStatus: (id: string, resolved: boolean, note: string) => call<{ ok: true }>('POST', `/v1/admin/errors/${id}/status`, { resolved, note }),
  supportThread: (id: string) => call<{ thread: { subject: string; status: string }; messages: { id: string; fromStaff: boolean; author: string; body: string; at: string }[] }>('GET', `/v1/admin/support/${id}`),
  supportReply: (id: string, message: string) => call<{ ok: true }>('POST', `/v1/admin/support/${id}/reply`, { message }),
  supportClose: (id: string, closed: boolean) => call<{ ok: true }>('POST', `/v1/admin/support/${id}/close`, { closed }),
  metrics: (days: number, kind: string, from = '', to = '', chain = '') =>
    call<{
      series: { day: string; ok: number; failed: number; ok_before: number; failed_before: number }[]
      totals: { p: 'now' | 'before'; ok: number; failed: number; active: number }[]
      volume: { p: 'now' | 'before'; asset: string; total: string }[]
      naira: { p: 'now' | 'before'; k: 'bought' | 'cashed'; total: string }[]
      fees: { p: 'now' | 'before'; total: string }[]
    }>('GET', `/v1/admin/metrics?days=${days}&kind=${kind}&chain=${chain}${from && to ? `&from=${from}&to=${to}` : ''}`),
  health: (fresh = false) => call<{ checkedAt: string; checks: { name: string; state: 'operational' | 'degraded' | 'down'; detail: string }[] }>('GET', `/v1/admin/health${fresh ? '?fresh=1' : ''}`),
  search: (q: string) => call<{ groups: { key: string; items: Row[] }[] }>('GET', `/v1/admin/search?q=${encodeURIComponent(q)}`),
  owed: () => call<Record<'purchases' | 'refunds' | 'deposits' | 'fees', { n: number; total: string; xlm?: string }> & { byAsset: { asset: string; total: string }[] }>('GET', '/v1/admin/owed'),
  removeStaff: (email: string) => call<{ ok: true }>('DELETE', `/v1/admin/staff/${encodeURIComponent(email)}`),
  // Actions
  forwardDeposit: (opId: string, wallet: string, confirmFailed: boolean, note?: string) => call<{ ok: true; tx: string }>('POST', `/v1/admin/deposits/${encodeURIComponent(opId)}/forward`, { wallet, confirmFailed, note: note || undefined }),
  resolveDeposit: (opId: string, note: string) => call<{ ok: true }>('POST', `/v1/admin/deposits/${encodeURIComponent(opId)}/resolve`, { note }),
  revokeApp: (id: string) => call<{ ok: true }>('POST', `/v1/admin/apps/${id}/revoke`, {}),
  reviewMerchant: (id: string, approve: boolean, note?: string) => call<{ ok: true }>('POST', `/v1/stellar/admin/merchants/${id}/review`, { approve, note: note || undefined }),
  approveDeveloper: (id: string, note?: string) => call<{ code: string; emailed: boolean }>('POST', `/v1/connect/admin/access-requests/${id}/approve`, { note: note || undefined }),
  rejectDeveloper: (id: string, note?: string) => call<unknown>('POST', `/v1/connect/admin/access-requests/${id}/reject`, { note: note || undefined }),
  retryWebhook: (id: string) => call<{ ok: true }>('POST', `/v1/admin/webhooks/${id}/retry`, {}),
  answerDispute: (id: string, status: 'resolved' | 'declined', answer: string) => call<{ ok: true }>('POST', `/v1/admin/disputes/${encodeURIComponent(id)}/answer`, { status, answer }),
  stopRecurring: (id: string) => call<{ ok: true }>('POST', `/v1/admin/recurring/${id}/stop`, {}),
  /** The raw query string for a browse, for links and CSV export. */
  qs,
}

export interface RecoveryProgress { linkSentAt: string | null; linkSentBy: string | null; startedAt: string | null; readyAt: string | null; endedAt: string | null; outcome: 'recovered' | 'cancelled' | null; approvedBy: string | null }
export interface Approval { id: string; challenge: string; credentialId: string; waitHours: number; threshold: number; deviceKey: string }
export interface Assertion { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string }
export interface RecoverAccount {
  wallet: string
  name: string | null
  createdAt: string
  locked: boolean
  /** Whether Klyro can start a recovery. null: the network did not answer. */
  guarded: boolean | null
  /** Klyro is a guardian on-chain, even with no email to send a code to. */
  guardian: boolean
  email: string | null
  /** What their recovery code opens besides Stellar. Null: they never made one. */
  code: { halves: boolean; btc: boolean; gno: boolean; sui: boolean } | null
  guardians: number
  threshold: number
  waitHours: number | null
  pending: { approvals: number; readyAt: string | null } | null
  recovery: RecoveryProgress | null
}
export type RecentRecovery = RecoveryProgress & { wallet: string; name: string | null }
export interface Tx {
  type: string
  id: string
  at: string
  address: string | null
  /** Who it is about, by name. */
  who: string | null
  /** One record only: why it ran out of time. */
  note?: string | null
  asset: string | null
  amount: string | null
  from_chain: string | null
  to_chain: string | null
  state: 'settled' | 'pending' | 'failed' | 'refunded'
  tx_hash: string | null
  ref: string | null
  error: string | null
  stage: string
  info: Record<string, string | number | null>
}

/** What one address holds on one network. `assets` is null when there is no account, or when it could not be read (`error`). */
export interface Holding {
  chain: string
  network: string
  name: string
  address: string | null
  assets: { asset: string; amount: string }[] | null
  error?: string
}

/** What Klyro can know of a customer's money: their own wallet, where the app had their purchases sent, and what the app was paid. */
export interface CustomerBalance {
  app: string
  wallets: { address: string; holdings: Holding[] }[]
  paidToApp: { orders: number; usdc: string }
  sentTo: (Holding & { orders: number })[]
}

export interface LogRow {
  id: string
  at: string
  level: 'info' | 'warn' | 'error'
  kind: string
  message: string
  request_id: string | null
  ms: number | null
  meta: Record<string, unknown> | null
  stack: string | null
}

export interface ErrorGroup {
  id: string
  message: string
  place: string | null
  count: number
  last_day: number
  first_seen: string
  last_seen: string
  status: 'open' | 'resolved'
  resolution: string | null
  resolved_by: string | null
}

export interface Developer {
  owner: string
  company: string | null
  approved_at: string | null
  contact: string | null
  email: string | null
  website: string | null
  use_case: string | null
  balance_usd: string | null
  topup_memo: string | null
  topups: { usd: string; tx_hash: string; created_at: string }[]
  apps: { id: string; name: string; origins: string[] | null; key_prefix: string; read_key_prefix: string | null; settlement_address: string | null; fee_paid_by: string; webhook_url: string | null; created_at: string; revoked_at: string | null; /** Naira orders in 30 days that did not say who gets the USDC. */ unchosen: number; wallets: number; wallets30: number; calls: { day: string; n: number }[]; usage: { metric: string; count: number; amount: string | null }[]; earned: { asset: string; total: string; recent: string }[]; failures: { method: string; path: string; status: number; code: string | null; reason: string | null; count: number; last_at: string }[] }[]
}
