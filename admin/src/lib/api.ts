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

export const api = {
  login: (email: string) => call<{ ok: true }>('POST', '/v1/admin/login', { email }),
  verify: (email: string, code: string) => call<{ token: string; email: string; expiresIn: number }>('POST', '/v1/admin/login/verify', { email, code }),
  logout: () => call<{ ok: true }>('POST', '/v1/admin/logout', {}),
  me: () => call<{ staff: true; email: string; role: Role }>('GET', '/v1/admin/me'),
  catalog: () => call<{ resources: ResourceInfo[] }>('GET', '/v1/admin/catalog'),
  browse: (key: string, p: BrowseParams) => call<Page>('GET', `/v1/admin/browse/${key}?${qs(p)}`),
  facets: (key: string) => call<Record<string, { value: string | null; n: number }[]>>('GET', `/v1/admin/facets/${key}`),
  user: (address: string) => call<{ account: Row; counts: Record<string, number>; balances: { exists: boolean | null; xlm: string | null; usdc: string | null } | null }>('GET', `/v1/admin/users/${address}`),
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
  metrics: (days: number, kind: string) =>
    call<{
      series: { day: string; ok: number; failed: number }[]
      totals: { p: 'now' | 'before'; ok: number; failed: number; active: number }[]
      volume: { p: 'now' | 'before'; asset: string; total: string }[]
      naira: { p: 'now' | 'before'; k: 'bought' | 'cashed'; total: string }[]
      fees: { p: 'now' | 'before'; total: string }[]
    }>('GET', `/v1/admin/metrics?days=${days}&kind=${kind}`),
  health: () => call<{ checkedAt: string; checks: { name: string; state: 'operational' | 'degraded' | 'down'; detail: string }[] }>('GET', '/v1/admin/health'),
  search: (q: string) => call<{ groups: { key: string; items: Row[] }[] }>('GET', `/v1/admin/search?q=${encodeURIComponent(q)}`),
  owed: () => call<Record<'purchases' | 'refunds' | 'deposits' | 'fees', { n: number; total: string }>>('GET', '/v1/admin/owed'),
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
