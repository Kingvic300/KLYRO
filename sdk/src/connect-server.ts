/**
 * Klyro Connect for your server (Node 18+, Deno, edge runtimes): payment requests, payment status, message checks
 * and webhook verification. Keep the API key on the server.
 */
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { SignedMessage } from './connect.js'

export interface PaymentRequest {
  id: string
  url: string
  status: 'open' | 'pending' | 'paid' | 'failed' | 'expired' | 'refunded'
  paidTx?: string | null
  paidBy?: string | null
}

export class KlyroServer {
  private readonly key: string
  private readonly api: string
  constructor(o: { apiKey: string; apiUrl?: string }) {
    this.key = o.apiKey
    this.api = (o.apiUrl ?? 'https://api.klyro.app').replace(/\/$/, '')
  }
  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(`${this.api}${path}`, { method, headers: { 'content-type': 'application/json', 'x-klyro-key': this.key }, body: body === undefined ? undefined : JSON.stringify(body) })
    const j = (await r.json().catch(() => ({}))) as T & { error?: string; code?: string }
    if (!r.ok) throw Object.assign(new Error(j.error ?? `Klyro answered ${r.status}`), { code: j.code ?? 'error', status: r.status })
    return j
  }
  /** A request your customer pays in the Klyro popup (or by opening `url`). */
  createPaymentRequest(r: { to: string; asset: 'XLM' | 'USDC'; amount?: string; memo?: string; expiresInSecs?: number }) {
    return this.req<PaymentRequest>('POST', '/v1/connect/payment-requests', r)
  }
  getPaymentRequest(id: string) {
    return this.req<PaymentRequest & { to: string; asset: string; amount: string | null }>('GET', `/v1/connect/payment-requests/${encodeURIComponent(id)}`)
  }
  /** True when `signed` came from a passkey on that Klyro account, for your app and this exact message. */
  async verifyMessage(signed: SignedMessage) {
    return (await this.req<{ valid: boolean; reason?: string }>('POST', '/v1/connect/verify-message', signed)).valid
  }
}

/** Checks the X-Klyro-Signature header of a webhook against the raw body. */
export function verifyWebhook(rawBody: string, header: string | null | undefined, secret: string, toleranceSecs = 300) {
  if (!header) return false
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]))
  const t = Number(parts.t)
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSecs) return false
  const enc = new TextEncoder()
  const want = bytesToHex(hmac(sha256, enc.encode(secret), enc.encode(`${t}.${rawBody}`)))
  const got = parts.v1 ?? ''
  if (want.length !== got.length) return false
  let diff = 0 // constant time
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i)
  return diff === 0
}
