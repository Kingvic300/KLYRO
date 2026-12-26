/**
 * Klyro Connect for your server (Node 18+, Deno, edge runtimes): payment requests, naira collections,
 * payment status, message checks and webhook verification. Keep the API key on the server.
 */
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { SignedMessage } from './connect.js'

/**
 * A payment request. Payments from Klyro wallets carry no on-chain memo (they are Soroban
 * transactions): match them by `id` or `paidTx`, or give `to` as a muxed M address (or `memoId`),
 * whose 64-bit ID the token contract records with the transfer.
 */
export interface PaymentRequest {
  id: string
  status: 'open' | 'pending' | 'paid' | 'failed' | 'expired' | 'refunded'
  /** The address paid: an M address when the request was made with `memoId`. */
  to: string
}
export interface PaymentRequestDetail extends PaymentRequest {
  asset: 'XLM' | 'USDC'
  /** What was asked; null when any amount is accepted. */
  requestedAmount: string | null
  /** What the payer paid in total. */
  paidAmount: string | null
  /** Klyro's fee taken in the payment ("0" when it was charged to your balance). */
  fee: string | null
  /** What reached `to`: paidAmount less fee. */
  receivedAmount: string | null
  /** 'merchant': fee taken from the payment. 'payer': added on top. */
  feePaidBy: 'merchant' | 'payer'
  refundedAmount: string
  metadata: Record<string, unknown> | null
  createdAt: string | null
  /** @deprecated since 2026-12-05: use requestedAmount. */
  amount: string | null
  /** The request's memo, kept by Klyro (not on-chain). */
  memo: string | null
  expiresAt: string | null
  paidTx: string | null
  paidBy: string | null
  /** @deprecated since 2026-12-05: use fee. */
  klyroFee: string | null
  paidAt: string | null
}

export interface KlyroAccount {
  address: string
  isKlyro: boolean
  username: string | null
  /** null: Klyro can't tell (a contract that isn't a Klyro wallet). */
  canReceive: { USDC: boolean | null; XLM: boolean | null }
  note?: string
}
export interface KlyroPayout {
  id: string
  /** Set on refunds: the payment request refunded. */
  requestId: string | null
  to: string
  username: string | null
  asset: 'USDC' | 'XLM'
  amount: string
  status: 'awaiting_deposit' | 'delivering' | 'delivered' | 'failed' | 'expired'
  customerRef: string | null
  metadata: Record<string, unknown> | null
  depositTx: string | null
  deliveredTx: string | null
  refundTx: string | null
  error: string | null
  expiresAt: string
  createdAt: string
}
export interface SwapInput {
  from: { chain: string; asset: string }
  /** To a Klyro user: chain 'stellar', asset 'USDC', and their account (C…) or Klyro ID as `address`. */
  to: { chain: string; asset: string; address: string }
  /** What the user sends, as decimal text. */
  amount: string
  /** The user's own address on the `from` network. Coins come back here if the swap can't finish. */
  refundTo: string
  /** 10 to 500; 100 (1%) by default. */
  slippageBps?: number
}
export interface SwapQuote {
  from: { chain: string; asset: string; amount: string; usd: number | null }
  to: { chain: string; asset: string; address: string; expectedAmount: string; minAmount: string; usd: number | null }
  /** Klyro's fee, already taken off the amounts. '0' unless the coin goes to a Klyro account. */
  klyroFeeUsdc: string
  /** The swap network's own estimate, often too short. */
  timeEstimateSecs: number | null
}
export interface Swap {
  id: string
  customerRef: string | null
  status: 'awaiting_deposit' | 'processing' | 'incomplete' | 'completed' | 'refunded' | 'failed' | 'expired' | 'cancelled'
  from: { chain: string; asset: string; amount: string }
  /** `amount` is what was delivered, once completed. */
  to: { chain: string; asset: string; address: string; expectedAmount: string; minAmount: string; amount: string | null }
  /** Pay exactly `amount` here, with `memo` when there is one (always on Stellar). */
  deposit: { address: string; memo: string | null; amount: string }
  refundTo: string
  depositTx: string | null
  deliveredTx: string | null
  refundTx: string | null
  error: string | null
  metadata: Record<string, unknown> | null
  expiresAt: string
  createdAt: string
}

export interface KlyroPayoutDeposit {
  address: string
  memo: string
  muxed: string
  asset: 'USDC' | 'XLM'
  amount: string
  expiresAt: string
}

/** A naira payment one of your users makes by bank transfer; you receive USDC at your settlement address, or a coin on another network when the order asks for it. */
export interface NairaOrder {
  id: string
  customerRef: string | null
  /** Show this to your user: the bank account to transfer `amountNgn` to, before `expiresAt`. */
  payTo: { bank: string; accountNumber: string; accountName: string }
  amountNgn: string
  amountUsdc: string
  feeUsdc: string
  /** What reaches `settleTo`. */
  deliverUsdc: string
  rate: string
  expiresAt: string
  status: 'awaiting_payment' | 'processing' | 'received' | 'delivered' | 'failed' | 'expired' | 'refunding' | 'refunded'
  /** The transaction that delivered it, on `settle.chain`. */
  deliveredTx: string | null
  /** Same as `settle.address`. */
  settleTo: string
  /** Where it is delivered. `asRequested` is false when another network was asked for and USDC on Stellar was paid instead. Amounts are null until a bridged order is priced. */
  settle: { chain: string; asset: string; address: string; expectedAmount: string | null; minAmount: string | null; asRequested: boolean }
  /** Why something went differently, in plain words. */
  error: string | null
  metadata: Record<string, unknown> | null
  createdAt: string
}

/** Where to deliver a naira order. `asset` is USDC when left out. */
export interface NairaSettle {
  chain: string
  asset?: string
  address: string
}

/** A naira payout to a bank account, funded by USDC you send from your own wallet. */
export interface NairaPayout {
  id: string
  amountNgn: string
  amountUsdc: string
  rate: string
  bank: { name: string; code: string; accountLast4: string; accountName: string }
  /** Klyro's fee on this payout, in USDC (included in the deposit amount). */
  klyroFeeUsdc: string | null
  status: 'awaiting_deposit' | 'deposited' | 'processing' | 'success' | 'refund_due' | 'refunding' | 'refunded' | 'failed' | 'expired'
  paidNgn: string | null
  refund: { amount: string; tx: string | null } | null
  /** Where a failed payout's USDC comes back to (your settlement address). */
  refundTo: string
  customerRef: string | null
  metadata: Record<string, unknown> | null
  error: string | null
  deadline: string
  createdAt: string
}

export class KlyroServer {
  private readonly key: string
  private readonly api: string
  constructor(o: { apiKey: string; apiUrl?: string }) {
    this.key = o.apiKey
    this.api = (o.apiUrl ?? 'https://api.klyro.usestakesync.xyz').replace(/\/$/, '')
  }
  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(`${this.api}${path}`, { method, headers: { 'content-type': 'application/json', 'x-klyro-key': this.key }, body: body === undefined ? undefined : JSON.stringify(body) })
    const j = (await r.json().catch(() => ({}))) as T & { error?: string; code?: string }
    if (!r.ok) throw Object.assign(new Error(j.error ?? `Klyro answered ${r.status}`), { code: j.code ?? 'error', status: r.status })
    return j
  }
  /** A request your customer pays in the Klyro popup (or by opening `url`). */
  createPaymentRequest(r: { to: string; memoId?: string; asset: 'XLM' | 'USDC'; amount?: string; memo?: string; expiresInSecs?: number; feePaidBy?: 'merchant' | 'payer'; idempotencyKey?: string; metadata?: Record<string, unknown> }) {
    return this.req<PaymentRequestDetail & { url: string; replayed: boolean }>('POST', '/v1/connect/payment-requests', r)
  }
  /** Refunds a paid request to the payer: fund `deposit` and Klyro delivers it. `amount` defaults to everything not yet refunded. */
  refundPaymentRequest(id: string, r: { amount?: string; idempotencyKey: string; metadata?: Record<string, unknown> }) {
    return this.req<{ refund: KlyroPayout; deposit: KlyroPayoutDeposit; replayed: boolean }>('POST', `/v1/connect/payment-requests/${encodeURIComponent(id)}/refunds`, r)
  }
  listRefunds(id: string) {
    return this.req<{ items: KlyroPayout[] }>('GET', `/v1/connect/payment-requests/${encodeURIComponent(id)}/refunds`)
  }
  /** A cash-out your app opened with cashOut(): its status (no bank account name or number). */
  getCashout(id: string) {
    return this.req<{ cashout: { id: string; status: string; amountNgn: string; amountUsdc: string; bank: { name: string; accountLast4: string }; paidNgn: string | null; refunded: boolean; error: string | null; createdAt: string; updatedAt: string } }>('GET', `/v1/connect/cashouts/${encodeURIComponent(id)}`)
  }
  getPaymentRequest(id: string) {
    return this.req<PaymentRequestDetail>('GET', `/v1/connect/payment-requests/${encodeURIComponent(id)}`)
  }
  /** The request a transaction paid, if it was one of yours (empty otherwise). */
  async findPaymentRequestByTx(paidTx: string) {
    return (await this.req<{ items: PaymentRequestDetail[] }>('GET', `/v1/connect/payment-requests?paidTx=${encodeURIComponent(paidTx)}`)).items[0] ?? null
  }
  /* ------------------------------------------------ swaps */
  /** Every coin that can be swapped now; any can be either side. */
  async swapAssets() {
    return (await this.req<{ items: { chain: string; chainName: string; asset: string; decimals: number }[] }>('GET', '/v1/connect/swaps/assets')).items
  }
  /** What a swap would deliver. Opens nothing. */
  async quoteSwap(s: SwapInput) {
    return (await this.req<{ quote: SwapQuote }>('POST', '/v1/connect/swaps/quote', s)).quote
  }
  /** Opens a swap: the user pays `swap.deposit` from their own wallet, and the coin arrives at `to.address`. */
  createSwap(s: SwapInput & { idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }) {
    return this.req<{ swap: Swap; replayed: boolean }>('POST', '/v1/connect/swaps', s)
  }
  async getSwap(id: string) {
    return (await this.req<{ swap: Swap }>('GET', `/v1/connect/swaps/${encodeURIComponent(id)}`)).swap
  }
  async listSwaps(customerRef?: string) {
    return (await this.req<{ items: Swap[] }>('GET', `/v1/connect/swaps${customerRef ? `?customerRef=${encodeURIComponent(customerRef)}` : ''}`)).items
  }
  /** Optional: names the transaction that paid, so it need not be looked for. */
  async submitSwapDeposit(id: string, txHash: string) {
    return (await this.req<{ swap: Swap }>('POST', `/v1/connect/swaps/${encodeURIComponent(id)}/deposit`, { txHash })).swap
  }
  /** Stops a swap nobody has paid. */
  async cancelSwap(id: string) {
    return (await this.req<{ swap: Swap }>('POST', `/v1/connect/swaps/${encodeURIComponent(id)}/cancel`)).swap
  }
  /* ------------------------------------------------ Klyro users */
  /** Whether an address (G/C/M) or username is a Klyro wallet, and whether it can receive USDC and XLM. Check before you send. */
  lookupAccount(addressOrUsername: string) {
    return this.req<KlyroAccount>('GET', `/v1/connect/accounts/${encodeURIComponent(addressOrUsername)}`)
  }
  /** Pays a Klyro user: fund `deposit` (send exactly deposit.amount of deposit.asset with deposit.memo) and Klyro delivers it. */
  createKlyroPayout(p: { to: string; asset: 'USDC' | 'XLM'; amount: string; idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }) {
    return this.req<{ payout: KlyroPayout; deposit: KlyroPayoutDeposit; replayed: boolean }>('POST', '/v1/connect/payouts/klyro', p)
  }
  getKlyroPayout(id: string) {
    return this.req<{ payout: KlyroPayout; deposit: KlyroPayoutDeposit | null }>('GET', `/v1/connect/payouts/klyro/${encodeURIComponent(id)}`)
  }
  listKlyroPayouts(customerRef?: string) {
    return this.req<{ items: KlyroPayout[] }>('GET', `/v1/connect/payouts/klyro${customerRef ? `?customerRef=${encodeURIComponent(customerRef)}` : ''}`)
  }
  /* ------------------------------------------------ naira collections */

  /** Naira per USDC right now, Klyro's fee and the order limits. */
  nairaRate() {
    return this.req<{ rate: number; currency: 'NGN'; per: 'USDC'; feeBps: number; minNgn: number; maxNgn: number }>('GET', '/v1/connect/naira/rate')
  }
  /** Every network and coin a naira order can be delivered as right now. */
  async nairaNetworks() {
    return (await this.req<{ items: { chain: string; chainName: string; asset: string; maxNgn: number }[] }>('GET', '/v1/connect/naira/networks')).items
  }
  /** What a naira order would deliver on another network, and the fees. Nothing is opened. */
  quoteNairaOrder(q: { amountNgn: number } & NairaSettle) {
    const p = new URLSearchParams({ amountNgn: String(q.amountNgn), chain: q.chain, address: q.address, ...(q.asset ? { asset: q.asset } : {}) })
    return this.req<{ amountNgn: number; rate: number; amountUsdc: string; feeUsdc: string; networkFeeUsdc: string; settle: { chain: string; asset: string; address: string; expectedAmount: string; minAmount: string }; timeEstimateSecs: number }>('GET', `/v1/connect/naira/quote?${p}`)
  }
  /** Registers one of your users and checks their NIN, once. `customerRef` is your own ID for them. */
  verifyNairaCustomer(c: { customerRef: string; firstName: string; lastName: string; email: string; phone: string; nin: string }) {
    return this.req<{ customerRef: string; verified: boolean }>('POST', '/v1/connect/naira/customers', c)
  }
  getNairaCustomer(customerRef: string) {
    return this.req<{ customerRef: string; verified: boolean }>('GET', `/v1/connect/naira/customers/${encodeURIComponent(customerRef)}`)
  }
  /**
   * Opens a naira payment for a verified user. Show them `order.payTo` and `order.amountNgn`; credit
   * them when the `naira.order.delivered` webhook arrives. Reusing `idempotencyKey` returns the same order.
   * `settle` delivers it on another network (see `nairaNetworks`) instead of your Stellar settlement address, up to 1,000 USDC an order.
   */
  createNairaOrder(o: { customerRef: string; amountNgn: number; idempotencyKey: string; metadata?: Record<string, unknown>; settle?: NairaSettle }) {
    return this.req<{ order: NairaOrder; replayed: boolean }>('POST', '/v1/connect/naira/orders', o)
  }
  async getNairaOrder(id: string) {
    return (await this.req<{ order: NairaOrder }>('GET', `/v1/connect/naira/orders/${encodeURIComponent(id)}`)).order
  }
  async listNairaOrders(customerRef?: string) {
    return (await this.req<{ items: NairaOrder[] }>('GET', `/v1/connect/naira/orders${customerRef ? `?customerRef=${encodeURIComponent(customerRef)}` : ''}`)).items
  }

  /* ------------------------------------------------ naira payouts */

  /** Banks Klyro can pay out to. */
  async nairaBanks() {
    return (await this.req<{ items: { name: string; code: string }[] }>('GET', '/v1/connect/naira/banks')).items
  }
  /** The name the bank holds for an account: show it to your user before paying out. */
  async verifyBank(bankCode: string, accountNumber: string) {
    return (await this.req<{ accountName: string }>('POST', '/v1/connect/naira/verify-bank', { bankCode, accountNumber })).accountName
  }
  /**
   * Pays naira into a bank account. Send exactly `deposit.amount` USDC (the payout plus Klyro's 0.5%)
   * on Stellar to `deposit.address` with `deposit.memo` as an ID memo (or to `deposit.muxed`) before
   * `deposit.expiresAt`. Klyro forwards the payout and keeps its fee; too little is sent back.
   * Reusing `idempotencyKey` returns the same payout.
   */
  createNairaPayout(p: { bankCode: string; accountNumber: string; amountNgn: number; idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }) {
    return this.req<{ payout: NairaPayout; deposit: { address: string; memo: string; muxed: string; asset: 'USDC'; amount: string; payoutUsdc: string; klyroFeeUsdc: string; expiresAt: string }; replayed: boolean }>('POST', '/v1/connect/naira/payouts', p)
  }
  async getNairaPayout(id: string) {
    return (await this.req<{ payout: NairaPayout }>('GET', `/v1/connect/naira/payouts/${encodeURIComponent(id)}`)).payout
  }
  async listNairaPayouts(customerRef?: string) {
    return (await this.req<{ items: NairaPayout[] }>('GET', `/v1/connect/naira/payouts${customerRef ? `?customerRef=${encodeURIComponent(customerRef)}` : ''}`)).items
  }

  /**
   * True when `signed` came from a passkey on that Klyro account, for your app and this exact message.
   * It does not check your login message's expiry or nonce: build the message on your server, store
   * the nonce, and reject a reused or expired one yourself (see "Log in with Klyro" in the README).
   */
  async verifyMessage(signed: SignedMessage) {
    return (await this.req<{ valid: boolean; reason?: string }>('POST', '/v1/connect/verify-message', signed)).valid
  }
}

/**
 * The WebAuthn challenge the Klyro popup signs for `signMessage(message)`: sha256 of the domain
 * separator, your app id and the exact message. The app id is what binds the signature to your
 * app, so a signature made for another app cannot verify here. You usually do not need this:
 * `verifyMessage` above recomputes it on Klyro's server. It is exported for local checks and tests.
 */
export function messageChallenge(appId: string, message: string): Uint8Array {
  return sha256(new TextEncoder().encode(`KLYRO_MESSAGE_V1\napp:${appId}\n${message}`))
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
