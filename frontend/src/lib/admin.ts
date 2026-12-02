/**
 * Klyro Admin API. Staff sign in with their Klyro wallet's passkey (a wallet on the staff list);
 * the admin token is a fallback, kept in this tab only. Every call uses whichever is present.
 */
import { API_URL } from './api'
import { StellarError, ensureSignedIn, myAddress, myPasskey, signInWithAnyPasskey } from './stellar'

const ADMIN_TOKEN = 'klyro.adminToken'
const SESSION = 'klyro.stellarToken'
export const adminToken = () => sessionStorage.getItem(ADMIN_TOKEN)
export const setAdminToken = (t: string | null) => (t ? sessionStorage.setItem(ADMIN_TOKEN, t) : sessionStorage.removeItem(ADMIN_TOKEN))

async function call<T>(method: string, path: string, body?: unknown, auth?: string): Promise<T> {
  if (!API_URL) throw new StellarError('This deployment has no Klyro server configured.', 'not_configured', 503)
  const bearer = auth ?? adminToken() ?? sessionStorage.getItem(SESSION)
  const res = await fetch(API_URL.replace(/\/$/, '') + path, {
    method,
    headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null)
  if (!res) throw new StellarError('Could not reach the Klyro server.', 'unreachable', 502)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new StellarError(data.error ?? `Request failed (${res.status})`, data.code ?? 'error', res.status)
  return data as T
}

export type Me = { staff: true; by: 'token' } | { staff: true; by: 'wallet'; address: string }

/** Signs in to Admin: the token if this tab has one, otherwise a passkey (one prompt; the wallet need not be unlocked). */
export async function adminSignIn(): Promise<Me> {
  if (!adminToken() && !sessionStorage.getItem(SESSION)) {
    if (myPasskey() && myAddress()) await ensureSignedIn()
    else await signInWithAnyPasskey()
  }
  return call<Me>('GET', '/v1/admin/me')
}
/** With the admin token (once): checks it, and adds this device's Klyro wallet to staff so it can sign in by passkey next time. */
export async function adminWithToken(token: string) {
  await call<Me>('GET', '/v1/admin/me', undefined, token)
  const address = myAddress()
  let added = false
  if (address) added = await call<{ ok: boolean }>('POST', '/v1/admin/staff', { address }, token).then((r) => r.ok, () => false)
  return { added, address }
}

export interface Overview {
  network: string | null
  counts: { wallets: number; wallets7d: number; developers: number; apps: number }
  attention: { devPending: number; merchantsPending: number; kycPending: number; depUnmatched: number; depFailed: number; cashoutStuck: number; cashoutRefundDue: number; onrampStuck: number }
  accounts: { paymaster: { address: string; exists: boolean | null; xlm: string | null; usdc: string | null } | null; deposit: { address: string; exists: boolean | null; xlm: string | null; usdc: string | null } | null }
  thresholds: { paymasterMinXlm: number }
}
export interface AdminMerchant { id: string; owner: string; address: string; name: string; category: string; website: string | null; status: 'pending' | 'verified' | 'rejected'; note: string | null; createdAt: string }
export interface AdminKyc { address: string; tier: number; name: string; dob: string | null; ninLast4: string | null; bvnLast4: string | null; homeAddress: Record<string, string> | null; idType: string | null; idLast4: string | null; status: string; note: string | null; updatedAt: string }
export interface AdminDeposit { opId: string; tx: string; from: string | null; asset: string; amount: string; memo: string | null; wallet: string | null; status: 'forwarding' | 'forwarded' | 'unmatched' | 'failed' | 'resolved'; forwardTx: string | null; error: string | null; staffNote: string | null; at: string }
export interface AdminOrder { id: string; app: string | null; wallet: string; status: string; providerStatus: string | null; amountNgn: string; amountUsdc: string; bank: string; linqOrder: string | null; refund: { amount: string; tx: string | null } | null; delivered: string | null; error: string | null; createdAt: string; updatedAt: string }
export interface AdminApp { id: string; name: string; company: string | null; owner: string; keyPrefix: string; webhookUrl: string | null; settlement: string; calls30d: number; revoked: boolean; createdAt: string }

export const admin = {
  overview: () => call<Overview>('GET', '/v1/admin/overview'),
  merchants: (status?: AdminMerchant['status']) => call<{ items: AdminMerchant[] }>('GET', `/v1/admin/merchants${status ? `?status=${status}` : ''}`),
  reviewMerchant: (id: string, approve: boolean, note?: string) => call<{ ok: boolean }>('POST', `/v1/stellar/admin/merchants/${id}/review`, { approve, note }),
  kyc: (status: 'pending' | 'approved' | 'rejected' = 'pending') => call<{ items: AdminKyc[] }>('GET', `/v1/admin/kyc?status=${status}`),
  reviewKyc: (address: string, approve: boolean, note?: string) => call<{ ok: boolean }>('POST', `/v1/stellar/admin/kyc/${address}/review`, { approve, note }),
  deposits: (status?: AdminDeposit['status']) => call<{ items: AdminDeposit[] }>('GET', `/v1/admin/deposits${status ? `?status=${status}` : ''}`),
  forwardDeposit: (opId: string, wallet: string, confirmFailed = false, note?: string) => call<{ ok: boolean; tx: string }>('POST', `/v1/admin/deposits/${encodeURIComponent(opId)}/forward`, { wallet, confirmFailed, note }),
  resolveDeposit: (opId: string, note: string) => call<{ ok: boolean }>('POST', `/v1/admin/deposits/${encodeURIComponent(opId)}/resolve`, { note }),
  orders: (type: 'cashout' | 'onramp', filter: 'attention' | 'open' | 'all') => call<{ items: AdminOrder[] }>('GET', `/v1/admin/orders?type=${type}&filter=${filter}`),
  apps: () => call<{ items: AdminApp[] }>('GET', '/v1/admin/apps'),
  revokeApp: (id: string) => call<{ ok: boolean }>('POST', `/v1/admin/apps/${id}/revoke`, {}),
  developers: (status?: string) => call<{ items: import('./stellar').AccessRequest[] }>('GET', `/v1/connect/admin/access-requests${status ? `?status=${status}` : ''}`),
  approveDeveloper: (id: string, note?: string) => call<{ request: import('./stellar').AccessRequest; code: string; emailed: boolean }>('POST', `/v1/connect/admin/access-requests/${id}/approve`, { note }),
  rejectDeveloper: (id: string, note?: string) => call<{ request: import('./stellar').AccessRequest }>('POST', `/v1/connect/admin/access-requests/${id}/reject`, { note }),
}
