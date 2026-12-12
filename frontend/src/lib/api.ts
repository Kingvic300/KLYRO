/**
 * Client for the Klyro server. Anything that moves fiat (Linq) or sends email
 * runs there: the Linq API key creates orders that move real naira and must
 * never ship in a browser bundle. Routes and the error shape mirror Veil's
 * wraith service: every failure is { error, code }.
 */
import { useEffect, useState } from 'react'

export const API_URL: string | undefined = import.meta.env.VITE_KLYRO_API || undefined

export interface Features {
  linq: boolean
  email: boolean
  /** Server can relay signed actions to the Klyro program right now. */
  relay: boolean
  /** Server can create and look up smart accounts. */
  accounts: boolean
  recovery: boolean
  emailGuardian: boolean
  /** The "Ask Klyro" helper is on (the server holds a Groq key). */
  assistant: boolean
}
/** Which features the server only simulates (MOCK=1). Simulated flows never move money. */
export interface MockFlags {
  naira: boolean
  email: boolean
  relay: boolean
}
const NONE: Features = { linq: false, email: false, relay: false, accounts: false, recovery: false, emailGuardian: false, assistant: false }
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
/*
 * Session-bound /v1 routes (backend/src/ngn/routes.ts). Money crosses the wire as integer strings:
 * USDC in base units (6 decimals) and naira in kobo. Every order spends a locked quote.
 */

export type NgnKind = 'onramp' | 'offramp'
export type NgnStatus = 'created' | 'awaiting_payment' | 'awaiting_deposit' | 'processing' | 'completed' | 'failed' | 'expired' | 'unknown'

/** Indicative terms, nothing locked. `rate` is NGN per USDC as a decimal string; the rest are kobo. Limits apply before the fee. */
export interface NgnTerms {
  rate: string
  feeNgnKobo: string
  minNgnKobo: string
  maxNgnKobo: string
}
/** A rate locked for a few minutes. amountNgnKobo is the naira that moves: paid (onramp, fee included) or received (offramp, fee deducted). */
export interface NgnQuote extends NgnTerms {
  quoteId: string
  amountUsdc: string
  amountNgnKobo: string
  expiresInSec: number
}
export interface NgnOrder {
  orderRef: string
  status: NgnStatus
  /** Onramp only: the vault's USDC token account the provider pays into. */
  settlementAddress: string | null
  /** Provider instructions: bank details for an onramp, a deposit address for an offramp. */
  payIn?: Record<string, string>
}
export interface NgnOrderStatus {
  orderRef: string
  status: NgnStatus
  amountUsdc: string
  amountNgnKobo: string
}
export interface BillProduct {
  id: string
  category: 'airtime' | 'data' | 'electricity' | 'cable' | 'betting'
  provider: string
  name: string
  amountNgn?: number
}

export const usdcToBase = (s: string): bigint => {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s.trim())
  if (!m) return 0n
  return BigInt(m[1] || '0') * 1_000_000n + BigInt((m[2] ?? '').slice(0, 6).padEnd(6, '0'))
}
export const baseToUsdc = (s: string | bigint) => Number(BigInt(s)) / 1e6
export const koboToNgn = (s: string | bigint) => Number(BigInt(s)) / 100

export const linq = {
  createCustomer: (c: { firstName: string; lastName: string; email: string; phone: string }) =>
    v1<{ customerRef: string; verified: boolean; created: boolean }>('POST', '/v1/ngn/customers', c),
  /** Whether the server holds a customer record and a verified NIN for this account. */
  customer: () => v1<{ exists: boolean; verified: boolean }>('GET', '/v1/ngn/customers/me'),
  verifyNin: (nin: string) => v1<{ verified: boolean }>('POST', '/v1/ngn/customers/verify', { nin }),
  /** Current rate, fee and limits without locking a quote. */
  terms: (kind: NgnKind) => v1<NgnTerms>('GET', kind === 'onramp' ? '/v1/ngn/onramp/rate' : '/v1/offramp/quote'),
  /** Locks a rate for `amountUsdc` (base units). */
  quote: (kind: NgnKind, amountUsdc: bigint) => v1<NgnQuote>('GET', `${kind === 'onramp' ? '/v1/ngn/onramp/rate' : '/v1/offramp/quote'}?amountUsdc=${amountUsdc}`),
  /** Spends a quote. Reuse the same idempotencyKey when retrying the same order. */
  createOrder: (kind: NgnKind, o: { quoteId: string; idempotencyKey: string; bankCode?: string; accountNumber?: string }) =>
    v1<NgnOrder>('POST', kind === 'onramp' ? '/v1/ngn/onramp/orders' : '/v1/offramp/orders', o),
  order: (orderRef: string) => v1<NgnOrderStatus>('GET', `/v1/ngn/orders/${encodeURIComponent(orderRef)}`),
  verifyBank: (bankCode: string, accountNumber: string) => v1<{ accountName: string }>('POST', '/v1/offramp/banks/verify', { bankCode, accountNumber }),
  billCatalog: (category: BillProduct['category']) => v1<BillProduct[]>('GET', `/v1/ngn/bills/catalog?category=${category}`),
  payBill: (o: { productId: string; customerId: string; amountNgn: number; refundAddress: string; idempotencyKey: string }) =>
    v1<{ orderId: string; status: string; token?: string }>('POST', '/v1/ngn/bills/orders', o),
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
    case 'amount_out_of_range':
      return { title: 'Amount out of range', body: e.message }
    case 'rate_out_of_date':
      return { title: 'Rate changed', body: 'Refresh the quote and try again.' }
    case 'customer_not_verified':
    case 'customer_not_found':
      return { title: 'Verify your NIN first', body: e.message }
    case 'idempotency_conflict':
      return { title: 'Order already placed', body: 'Get a new quote to place another order.' }
    case 'provider_timeout':
      return { title: 'Waiting on Linq', body: e.message }
    case 'unauthorized':
      return { title: 'Sign in again', body: e.message }
    default:
      return { title: 'Request failed', body: e.message }
  }
}
