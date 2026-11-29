/**
 * Client for the Klyro server. Anything that moves fiat (Linq) or sends email
 * runs there: the Linq API key creates orders that move real naira and must
 * never ship in a browser bundle. Routes and the error shape mirror Veil's
 * wraith service: every failure is { error, code }.
 */
import { useEffect, useState } from 'react'

export const API_URL: string | undefined = import.meta.env.VITE_KLYRO_API || undefined

export interface Features {
  assistant: boolean
  linq: boolean
  email: boolean
  /** Server can relay signed actions to the Klyro program right now. */
  relay: boolean
  /** Server can create and look up smart accounts. */
  accounts: boolean
  recovery: boolean
  emailGuardian: boolean
}
/** Which features the server only simulates (MOCK=1). Simulated flows never move money. */
export interface MockFlags {
  naira: boolean
  email: boolean
  relay: boolean
}
const NONE: Features = { assistant: false, linq: false, email: false, relay: false, accounts: false, recovery: false, emailGuardian: false }
const NO_MOCK: MockFlags = { naira: false, email: false, relay: false }
let mock: MockFlags = NO_MOCK
let features: Features | null = null
let pending: Promise<Features> | null = null

/** Which secrets the server holds. Read once from GET /health. */
export function loadFeatures(): Promise<Features> {
  if (features) return Promise.resolve(features)
  if (!API_URL) return Promise.resolve(NONE)
  pending ??= fetch(API_URL.replace(/\/$/, '') + '/health', { signal: AbortSignal.timeout(5000) })
    .then((r) => r.json())
    .then((b) => {
      mock = { ...NO_MOCK, ...b.mock }
      return (features = { ...NONE, ...b.features })
    })
    .catch(() => NONE)
  return pending
}

export function useFeatures(): Features | null {
  const [f, setF] = useState<Features | null>(features)
  useEffect(() => {
    let live = true
    loadFeatures().then((v) => live && setF(v))
    return () => {
      live = false
    }
  }, [])
  return f
}

/** Test-mode flags from GET /health. Null until the server answers. */
export function useMock(): MockFlags | null {
  return useFeatures() ? mock : null
}

/** True only when the server answered and has a key for this feature. */
export const apiConfigured = (feature: keyof Features = 'linq') => !!features?.[feature]

export class ApiError extends Error {
  code: string
  status: number
  retryAfterSeconds?: number
  constructor(message: string, code: string, status: number, retryAfterSeconds?: number) {
    super(message)
    this.code = code
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  if (!API_URL) throw new ApiError('This deployment has no Klyro server configured.', 'not_configured', 503)
  let res: Response
  try {
    res = await fetch(API_URL.replace(/\/$/, '') + path, {
      method,
      headers: body ? { 'content-type': 'application/json', 'x-network': 'mainnet' } : { 'x-network': 'mainnet' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(35_000),
    })
  } catch {
    throw new ApiError('Could not reach the Klyro server.', 'provider_unreachable', 502)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, data.code ?? 'internal_error', res.status, data.retryAfterSeconds)
  return data as T
}

/* ---------------------------------------------------------------- email */

/** Email and the email guardian (session-bound /v1 routes). The `account` argument is kept for callers; the session decides. */
async function v1<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { client } = await import('./backend')
  if (!client) throw new ApiError('This deployment has no Klyro server configured.', 'not_configured', 503)
  try {
    return await client.request<T>(method, path, body)
  } catch (e) {
    const x = e as { message: string; code?: string; status?: number; retryAfterSeconds?: number }
    throw new ApiError(x.message, x.code ?? 'internal_error', x.status ?? 500, x.retryAfterSeconds)
  }
}
export const email = {
  /** Sends a 6-digit code to `address` for the signed-in account. */
  start: (address: string, _account?: string) => v1<{ sent: true }>('POST', '/v1/auth/email/start', { email: address }),
  verify: (address: string, _account: string, code: string) => v1<{ verified: true; address: string }>('POST', '/v1/auth/email/verify', { email: address, code }),
  /** Server-held (KMS) guardian key that signs a recovery approval only after a fresh email code. */
  guardian: (_account?: string) => v1<{ guardian: string }>('POST', '/v1/guardians/email'),
}

/* ---------------------------------------------------------------- Linq naira rails */

export interface OnrampRate {
  rate: number // NGN per 1 USDC
  fee: number // NGN
  min: number
  max: number
}
export interface OnrampOrder {
  orderId: string
  bankName: string
  accountNumber: string
  accountName: string
  amountNgn: number
  expiresAt: string
}
export interface OnrampStatus {
  orderId: string
  status: 'pending' | 'paid' | 'completed' | 'expired' | 'failed'
  amountNgn: number
  amountUsdc: number
}
export interface OfframpQuote {
  rate: number
  fee: number
  receiveNgn: number
  expiresAt: string
}
export interface BillProduct {
  id: string
  category: 'airtime' | 'data' | 'electricity' | 'cable' | 'betting'
  provider: string
  name: string
  amountNgn?: number
}

export const linq = {
  onrampRate: (coin: string) => call<OnrampRate>('GET', `/ngn/onramp/rate?coin=${encodeURIComponent(coin)}`),
  createCustomer: (c: { customerRef: string; firstName: string; lastName: string; email: string; phone: string }) =>
    call<{ customerRef: string; verified: boolean; created: boolean }>('POST', '/ngn/customers', c),
  verifyNin: (customerRef: string, nin: string) => call<{ verified: boolean }>('POST', '/ngn/customers/verify', { customerRef, nin }),
  createOnramp: (o: { customerRef: string; amountNgn: number; coin: string; walletAddress: string; idempotencyKey: string }) =>
    call<OnrampOrder>('POST', '/ngn/onramp/orders', o),
  onrampStatus: (orderId: string) => call<OnrampStatus>('GET', `/ngn/onramp/orders/${encodeURIComponent(orderId)}`),
  offrampQuote: (coin: string, amount: number) => call<OfframpQuote>('GET', `/offramp/quote?coin=${encodeURIComponent(coin)}&amount=${amount}`),
  verifyBank: (bankCode: string, accountNumber: string) => call<{ accountName: string }>('POST', '/offramp/banks/verify', { bankCode, accountNumber }),
  createOfframp: (o: { coin: string; amount: number; bankCode: string; accountNumber: string; idempotencyKey: string }) =>
    call<{ orderId: string; depositAddress: string; memo?: string }>('POST', '/offramp/orders', o),
  billCatalog: (category: BillProduct['category']) => call<BillProduct[]>('GET', `/ngn/bills/catalog?category=${category}`),
  payBill: (o: { productId: string; customerId: string; amountNgn: number; refundAddress: string; idempotencyKey: string }) =>
    call<{ orderId: string; status: string; token?: string }>('POST', '/ngn/bills/orders', o),
}

export function explainApiError(e: unknown): { title: string; body?: string } {
  if (!(e instanceof ApiError)) return { title: 'Something went wrong', body: e instanceof Error ? e.message : String(e) }
  switch (e.code) {
    case 'not_configured':
      return { title: 'Not set up on the server', body: e.message }
    case 'mainnet_only':
      return { title: 'Mainnet only', body: 'Linq has no sandbox, so naira rails refuse to run on devnet.' }
    case 'rate_limited':
    case 'veil_rate_limited':
      return { title: 'Too many requests', body: e.retryAfterSeconds ? `Try again in ${e.retryAfterSeconds}s.` : 'Wait a moment and try again.' }
    case 'rate_out_of_date':
      return { title: 'Rate changed', body: 'Refresh the quote and try again.' }
    case 'customer_not_verified':
      return { title: 'Verify your NIN first', body: e.message }
    default:
      return { title: 'Request failed', body: e.message }
  }
}
