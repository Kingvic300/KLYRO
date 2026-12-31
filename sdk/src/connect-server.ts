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
  /**
   * To a Klyro user: chain 'stellar', asset 'USDC', and their account (C…) or Klyro ID as `address`. On another network, their Klyro
   * ID also works if they take payments from anyone there.
   */
  to: { chain: string; asset: string; address: string }
  /** What the user sends, as decimal text. */
  amount: string
  /**
   * The user's own address on the `from` network. Coins come back here if the swap can't finish. To spend from a Klyro account
   * (`from.chain` 'stellar'), put that account (C…) or Klyro ID here: the user then approves `swap.pay` in the popup.
   */
  refundTo: string
  /** 10 to 500; 100 (1%) by default. */
  slippageBps?: number
}
export interface SwapQuote {
  from: { chain: string; asset: string; amount: string; usd: number | null }
  to: { chain: string; asset: string; address: string; expectedAmount: string; minAmount: string; usd: number | null }
  /** Klyro's fee, already taken off the amounts. '0' unless the coin goes to a Klyro account. */
  klyroFeeUsdc: string
  /** From a Klyro account: what the user approves. `fee` is Klyro's part of `amount`. */
  pay: { asset: 'USDC' | 'XLM'; amount: string; fee: string } | null
  /** The swap network's own estimate, often too short. */
  timeEstimateSecs: number | null
  /** How long it usually takes in all. Show this one. */
  likelySecs: number
}
/** One coin on its own network. The sender's wallet signs and sends `tx`. */
export interface CoinTransfer {
  chain: string
  chainName: string
  asset: string
  amount: string
  sender: string
  /** The address that is paid; a Klyro ID is shown as the address it stands for. */
  recipient: string
  /** About what the network takes from the sender. Null where the wallet works it out. */
  networkFee: { asset: string; amount: string } | null
  /** Solana tokens: the sender also pays about 0.002 SOL to open the recipient's token account. */
  opensAccount: boolean
  tx: { kind: 'evm'; chainId: number; to: string; data: string; value: string } | { kind: 'solana'; transaction: string; lastValidBlockHeight: number } | { kind: 'sui'; json: string } | { kind: 'stellar'; xdr: string; networkPassphrase: string }
}
export interface CoinTransferStatus {
  chain: string
  txHash: string
  /** `waiting`: not seen yet. Never proof that nothing was sent. */
  state: 'waiting' | 'confirmed' | 'failed'
  final: boolean
  /** When the network took it. */
  at: string | null
  /** What each address gained, in the coins `transferAssets` lists. */
  received: { address: string; asset: string; amount: string }[]
  /** What each address lost. On Solana and Sui the network fee is part of it. */
  sent: { address: string; asset: string; amount: string }[]
}
/** A request to be paid in one coin on its own network, straight to `address`. */
export interface Receive {
  id: string
  /** Back to `awaiting_payment`, with `error` set, when the transaction named did not pay it. */
  status: 'awaiting_payment' | 'confirming' | 'paid' | 'expired' | 'cancelled'
  chain: string
  asset: string
  amount: string
  address: string
  payer: string | null
  txHash: string | null
  paidAmount: string | null
  paidAt: string | null
  error: string | null
  customerRef: string | null
  metadata: Record<string, unknown> | null
  expiresAt: string
  createdAt: string
}

export interface Swap {
  id: string
  customerRef: string | null
  status: 'awaiting_deposit' | 'processing' | 'incomplete' | 'completed' | 'refunded' | 'failed' | 'expired' | 'cancelled'
  from: { chain: string; asset: string; amount: string }
  /** `amount` is what was delivered, once completed. */
  to: { chain: string; asset: string; address: string; expectedAmount: string; minAmount: string; amount: string | null }
  /** From a Klyro account: open `klyro.pay(pay.requestId)` in the browser. `fee` is Klyro's part of `amount`. */
  pay: { requestId: string; asset: string; amount: string; fee: string } | null
  /** Pay exactly `amount` here, with `memo` when there is one (always on Stellar). Null when `pay` is set. */
  deposit: { address: string; memo: string | null; amount: string } | null
  refundTo: string
  depositTx: string | null
  deliveredTx: string | null
  refundTx: string | null
  error: string | null
  metadata: Record<string, unknown> | null
  expiresAt: string
  createdAt: string
}

export interface BillProduct {
  id: string
  category: string
  name: string
  provider: string
  /** Null when you choose the amount. */
  amountNgn: number | null
  /** What `customerId` is. */
  customer: 'phone' | 'meter' | 'smartcard'
}
export interface Bill {
  id: string
  status: 'awaiting_payment' | 'processing' | 'delivered' | 'refunding' | 'refunded' | 'expired' | 'cancelled'
  category: string
  productId: string
  product: string
  customerId: string
  amountNgn: number
  amountUsdc: string
  /** An electricity bill's meter token, once delivered. */
  token: string | null
  customerRef: string | null
  metadata: Record<string, unknown> | null
  depositTx: string | null
  refundTx: string | null
  error: string | null
  expiresAt: string
  createdAt: string
}
/** Two ways to pay a bill; whichever comes first counts. Both are null once it is paid or closed. */
export interface BillPayment {
  /** For a user with a Klyro account: `klyro.pay(pay.requestId)` in the browser, or send them to `url`. */
  pay: { requestId: string; url: string; asset: 'USDC'; amount: string } | null
  /** From your own Stellar wallet, with the memo. Klyro's fee is in `amount`. A refund goes to `refundTo`. */
  deposit: { address: string; memo: string; muxed: string; asset: 'USDC'; amount: string; klyroFeeUsdc: string; refundTo: string } | null
}

export interface Schedule {
  id: string
  status: 'awaiting_approval' | 'active' | 'completed' | 'cancelled' | 'expired'
  to: string
  asset: 'USDC' | 'XLM'
  amount: string
  everySecs: number
  payments: number
  /** The most it can ever take. */
  total: string
  label: string
  /** The Klyro account that approved it. */
  from: string | null
  /** Payments made so far. */
  paid: number
  lastTx: string | null
  lastError: string | null
  customerRef: string | null
  metadata: Record<string, unknown> | null
  approveBy: string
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

/** A naira payment one of your users makes by bank transfer; the USDC goes to the address the order gives, or to your settlement address when it says `{ to: 'app' }`. */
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
  /** Where it is delivered. `asRequested` is false when the address you gave could not be paid, so your settlement account got USDC on Stellar instead. Amounts are null until a bridged order is priced. */
  settle: { /** `app`: your own settlement account gets it. `address`: the one you gave does. */ to: 'app' | 'address'; chain: string; asset: string; address: string; expectedAmount: string | null; minAmount: string | null; asRequested: boolean }
  /** Why something went differently, in plain words. */
  error: string | null
  metadata: Record<string, unknown> | null
  createdAt: string
}

/** An address to deliver a naira order to, on `chain` (`stellar` for USDC on Stellar). `asset` is USDC when left out. */
export interface NairaSettle {
  chain: string
  asset?: string
  address: string
}
/** Who gets the USDC of a naira order: an address, such as your customer's wallet, or `{ to: 'app' }` when the money is your own. */
export type NairaSettleChoice = NairaSettle | { to: 'app' }

/** A network Klyro runs. The lists hold coin names; an empty list means that feature is not available there now. */
export interface KlyroNetwork {
  id: string
  name: string
  /** The name swaps and naira calls use, such as `eth` for Ethereum. */
  chain: string
  /** EVM chain id, or null. */
  chainId: number | null
  paused: boolean
  /** What a Klyro account holds there. `contract` is null for the network's own coin. */
  assets: { symbol: string; contract: string | null }[]
  swaps: string[]
  /** Coins a naira order can deliver there. */
  nairaIn: string[]
  /** Coins there that can pay for a naira payout. */
  nairaOut: string[]
  /** USDC can be moved from here with /v1/bridge. */
  usdcBridge: boolean
}

/** A coin that pays for a naira payout. `refundTo` is an address on `chain`: the coin goes back there if it can't be swapped. */
export interface PayoutCoin {
  chain: string
  asset: string
  amount: string
  refundTo: string
}

/** A naira payout to a bank account, funded by USDC you send from your own wallet or by a coin on any supported network. */
export interface NairaPayout {
  id: string
  amountNgn: string
  amountUsdc: string
  rate: string
  bank: { name: string; code: string; accountLast4: string; accountName: string }
  /** Klyro's fee on this payout, in USDC (included in the deposit amount). */
  klyroFeeUsdc: string | null
  /** `converting`: the coin in `from` has arrived and is being swapped. */
  status: 'awaiting_deposit' | 'converting' | 'deposited' | 'processing' | 'success' | 'refund_due' | 'refunding' | 'refunded' | 'failed' | 'expired'
  /** The coin that pays, when Klyro swaps one. The amounts above are estimates until it has been swapped. */
  from?: PayoutCoin | null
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

/** Which page of a list, newest first: `before` is the id of the last item you have. `limit` is up to 100. */
export interface ListPage {
  before?: string
  limit?: number
}
const listQuery = (customerRef?: string, page: ListPage = {}) => {
  const q = new URLSearchParams()
  if (customerRef) q.set('customerRef', customerRef)
  if (page.before) q.set('before', page.before)
  if (page.limit) q.set('limit', String(page.limit))
  return q.size ? `?${q}` : ''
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
  /* ------------------------------------------------ networks */
  /** Every network Klyro runs, and what each can do here now. `chain` is what swaps and naira calls take. */
  async networks() {
    return (await this.req<{ items: KlyroNetwork[] }>('GET', '/v1/connect/networks')).items
  }

  /* ------------------------------------------------ transfers */
  /** Every coin that can be sent on its own network. `contract` is null for the network's own coin. */
  async transferAssets() {
    return (await this.req<{ items: { chain: string; chainName: string; asset: string; decimals: number; contract: string | null }[] }>('GET', '/v1/connect/transfers/assets')).items
  }
  /** An unsigned transfer, such as MON to MON. Klyro sends nothing: the sender's wallet signs `tx` and pays the network fee. */
  async createTransfer(t: { chain: string; asset: string; amount: string; sender: string; recipient: string }) {
    return (await this.req<{ transfer: CoinTransfer }>('POST', '/v1/connect/transfers', t)).transfer
  }
  /** What a transaction did and who it paid. */
  async getTransfer(chain: string, txHash: string) {
    return (await this.req<{ status: CoinTransferStatus }>('GET', `/v1/connect/transfers/${encodeURIComponent(chain)}/${encodeURIComponent(txHash)}`)).status
  }

  /* ------------------------------------------------ receive requests */
  /** Asks to be paid in one coin on its own network. Name the paying wallet as `payer` when you know it. */
  createReceive(r: { chain: string; asset: string; amount: string; address: string; payer?: string; expiresInSecs?: number; idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }) {
    return this.req<{ receive: Receive; replayed: boolean }>('POST', '/v1/connect/receives', r)
  }
  async getReceive(id: string) {
    return (await this.req<{ receive: Receive }>('GET', `/v1/connect/receives/${encodeURIComponent(id)}`)).receive
  }
  async listReceives(customerRef?: string, page?: ListPage) {
    return (await this.req<{ items: Receive[] }>('GET', `/v1/connect/receives${listQuery(customerRef, page)}`)).items
  }
  /** Names the transaction that paid. You get `receive.paid` once it is final, or `receive.rejected` with the reason. */
  async submitReceivePayment(id: string, txHash: string) {
    return (await this.req<{ receive: Receive }>('POST', `/v1/connect/receives/${encodeURIComponent(id)}/paid`, { txHash })).receive
  }
  /** Stops a request nobody has paid. */
  async cancelReceive(id: string) {
    return (await this.req<{ receive: Receive }>('POST', `/v1/connect/receives/${encodeURIComponent(id)}/cancel`)).receive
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
  async listSwaps(customerRef?: string, page?: ListPage) {
    return (await this.req<{ items: Swap[] }>('GET', `/v1/connect/swaps${listQuery(customerRef, page)}`)).items
  }
  /** Optional: names the transaction that paid, so it need not be looked for. */
  async submitSwapDeposit(id: string, txHash: string) {
    return (await this.req<{ swap: Swap }>('POST', `/v1/connect/swaps/${encodeURIComponent(id)}/deposit`, { txHash })).swap
  }
  /** Stops a swap nobody has paid. */
  async cancelSwap(id: string) {
    return (await this.req<{ swap: Swap }>('POST', `/v1/connect/swaps/${encodeURIComponent(id)}/cancel`)).swap
  }
  /* ------------------------------------------------ bills */
  /** What can be bought in a category, and the naira rate. */
  billProducts(category: 'airtime' | 'data' | 'electricity' | 'cable') {
    return this.req<{ ngnPerUsdc: number; needsCustomer: boolean; items: BillProduct[] }>('GET', `/v1/connect/bills/products?category=${category}`)
  }
  /** The name on a meter or smartcard: show it before you charge. */
  async verifyBillCustomer(productId: string, customerId: string) {
    return (await this.req<{ name: string }>('POST', '/v1/connect/bills/verify', { productId, customerId })).name
  }
  /** Opens a bill, for 30 minutes. `customerRef` must be a verified naira customer when `needsCustomer` is true. */
  createBill(b: { productId: string; customerId: string; amountNgn?: number; idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }) {
    return this.req<{ bill: Bill; replayed: boolean } & BillPayment>('POST', '/v1/connect/bills', b)
  }
  getBill(id: string) {
    return this.req<{ bill: Bill } & BillPayment>('GET', `/v1/connect/bills/${encodeURIComponent(id)}`)
  }
  async listBills(customerRef?: string, page?: ListPage) {
    return (await this.req<{ items: Bill[] }>('GET', `/v1/connect/bills${listQuery(customerRef, page)}`)).items
  }
  /** Stops a bill nobody has paid. */
  async cancelBill(id: string) {
    return (await this.req<{ bill: Bill }>('POST', `/v1/connect/bills/${encodeURIComponent(id)}/cancel`)).bill
  }
  /* ------------------------------------------------ schedules */
  /** Proposes a payment that repeats. The user approves it once with `klyro.approveSchedule(id)`. At most 29 days from first to last. */
  createSchedule(s: { to: string; asset: 'USDC' | 'XLM'; amount: string; everySecs: number; payments: number; label: string; idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }) {
    return this.req<{ schedule: Schedule; replayed: boolean }>('POST', '/v1/connect/schedules', s)
  }
  async getSchedule(id: string) {
    return (await this.req<{ schedule: Schedule }>('GET', `/v1/connect/schedules/${encodeURIComponent(id)}`)).schedule
  }
  async listSchedules(customerRef?: string, page?: ListPage) {
    return (await this.req<{ items: Schedule[] }>('GET', `/v1/connect/schedules${listQuery(customerRef, page)}`)).items
  }
  /** Stops a schedule: no more payments go out. */
  async cancelSchedule(id: string) {
    return (await this.req<{ schedule: Schedule }>('POST', `/v1/connect/schedules/${encodeURIComponent(id)}/cancel`)).schedule
  }
  /* ------------------------------------------------ accounts shared with you */
  /**
   * Their address and balance on every network, if they agreed with `klyro.shareAccount({ networks: true })`. `address` is null where
   * they have no account yet; `balances` is null then, and when the network did not answer: never read it as zero.
   */
  accountNetworks(addressOrId: string) {
    return this.req<{ address: string; items: { id: string; name: string; address: string | null; balances: Record<string, string> | null }[] }>('GET', `/v1/connect/accounts/${encodeURIComponent(addressOrId)}/networks`)
  }
  /** The balance of an account whose owner agreed with `klyro.shareAccount()`. */
  accountBalance(addressOrId: string) {
    return this.req<{ address: string; balances: { USDC: string; XLM: string } }>('GET', `/v1/connect/accounts/${encodeURIComponent(addressOrId)}/balance`)
  }
  /** Its payments, newest first. For the next page, pass the `before` you were given. */
  accountHistory(addressOrId: string, q: { before?: string; limit?: number } = {}) {
    const p = new URLSearchParams({ ...(q.before ? { before: q.before } : {}), ...(q.limit ? { limit: String(q.limit) } : {}) })
    return this.req<{ address: string; items: { hash: string; direction: 'in' | 'out'; asset: string; amount: string; counterparty: string | null; at: string }[]; before: string | null }>('GET', `/v1/connect/accounts/${encodeURIComponent(addressOrId)}/history${p.size ? `?${p}` : ''}`)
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
  listKlyroPayouts(customerRef?: string, page?: ListPage) {
    return this.req<{ items: KlyroPayout[]; before: string | null }>('GET', `/v1/connect/payouts/klyro${listQuery(customerRef, page)}`)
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
   * `settle` says who gets the USDC: your customer's address on any network in `nairaNetworks`, or `{ to: 'app' }` for your own
   * settlement account. Without it the order is refused (`settle_required`). Check `order.settle` before showing the bank account.
   */
  createNairaOrder(o: { customerRef: string; amountNgn: number; idempotencyKey: string; metadata?: Record<string, unknown>; settle: NairaSettleChoice }) {
    return this.req<{ order: NairaOrder; replayed: boolean }>('POST', '/v1/connect/naira/orders', o)
  }
  async getNairaOrder(id: string) {
    return (await this.req<{ order: NairaOrder }>('GET', `/v1/connect/naira/orders/${encodeURIComponent(id)}`)).order
  }
  async listNairaOrders(customerRef?: string, page?: ListPage) {
    return (await this.req<{ items: NairaOrder[] }>('GET', `/v1/connect/naira/orders${listQuery(customerRef, page)}`)).items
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
   * Reusing `idempotencyKey` returns the same payout. Once that payout has expired unpaid it throws `payout_expired`: use a new key.
   *
   * To cash out another coin, send `from` instead of `amountNgn`: the chain, the coin, the amount and where it goes back to. The
   * deposit is then on that chain, with a memo only when `deposit.memo` is set. Klyro swaps it and pays the bank at the rate
   * of that moment. Error code `unsupported_asset`: Klyro can't take that coin; see `nairaPayoutNetworks`.
   */
  createNairaPayout(p: { bankCode: string; accountNumber: string; amountNgn: number; idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }): Promise<{ payout: NairaPayout; deposit: { chain: string; address: string; memo: string; muxed: string; asset: 'USDC'; amount: string; payoutUsdc: string; klyroFeeUsdc: string; expiresAt: string }; replayed: boolean }>
  createNairaPayout(p: { bankCode: string; accountNumber: string; from: PayoutCoin; idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }): Promise<{ payout: NairaPayout; deposit: { chain: string; address: string; memo: string | null; muxed?: string; asset: string; amount: string; expiresAt: string }; replayed: boolean }>
  createNairaPayout(p: object) {
    return this.req<any>('POST', '/v1/connect/naira/payouts', p)
  }
  /** Every coin on every network a naira payout can be paid with now. */
  async nairaPayoutNetworks() {
    return (await this.req<{ items: { chain: string; chainName: string; asset: string; decimals: number }[] }>('GET', '/v1/connect/naira/payouts/networks')).items
  }
  /** What cashing out a coin would pay into a bank, after every fee. Opens nothing. */
  async quoteNairaPayout(from: PayoutCoin) {
    return (await this.req<{ quote: { from: { chain: string; asset: string; amount: string }; expectedNgn: string; minNgn: string; rate: string; amountUsdc: string; klyroFeeUsdc: string; swapFeeUsdc: string; timeEstimateSecs: number | null } }>('POST', '/v1/connect/naira/payouts/quote', { from })).quote
  }
  /** Calls off a payout opened with `from` whose coin was not sent. */
  async cancelNairaPayout(id: string) {
    return (await this.req<{ payout: NairaPayout }>('POST', `/v1/connect/naira/payouts/${encodeURIComponent(id)}/cancel`, {})).payout
  }
  async getNairaPayout(id: string) {
    return (await this.req<{ payout: NairaPayout }>('GET', `/v1/connect/naira/payouts/${encodeURIComponent(id)}`)).payout
  }
  async listNairaPayouts(customerRef?: string, page?: ListPage) {
    return (await this.req<{ items: NairaPayout[] }>('GET', `/v1/connect/naira/payouts${listQuery(customerRef, page)}`)).items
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
