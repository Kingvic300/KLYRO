/** What the Klyro server sends and takes, for the parts this app uses. The same shapes as frontend/src/lib/stellar.ts. */
export type Asset = 'XLM' | 'USDC'
export type StellarAction =
  | { type: 'transfer'; asset: Asset; to: string; amount: string; memo?: string }
  | { type: 'swap'; from: Asset; to: Asset; amount: string; minOut: string; deadline: number }
  | { type: 'lock' }
  | { type: 'unlock' }
export interface Risk {
  level: 'info' | 'warn' | 'block'
  code: string
  title: string
  explain: string
}
export interface Fee {
  asset: string
  amount: string
}
export interface Preview {
  kind: string
  title: string
  summary: string
  effects: { asset: string; delta: string; counterparty: string }[]
  names?: Record<string, string>
  cashout?: { amountNgn: string; bankName: string; accountLast4: string; accountName: string } | null
  risks: Risk[]
  fee: (Fee & { owed?: string | null }) | null
  swapFee?: (Fee & { bps: number }) | null
  appFee?: (Fee & { app: string }) | null
  merchantFee?: (Fee & { merchant: string }) | null
  feeLater?: Fee | null
}
export interface Prepared {
  id: string | null
  payload: string | null
  preview: Preview
  blocked: boolean
  entry?: string | null
  validUntil?: number
}
export interface Sent {
  hash: string
  explorer: string
  outcome?: { kind: string; status: string; ok: boolean; error: string | null } | null
}
export interface AccountState {
  address: string
  exists: boolean
  limits: Record<string, { perTx: string; daily: string; spentToday: string }>
  lock: { at: number; byGuardian: boolean } | null
  balances: Record<string, string>
  feesOwed?: string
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
export interface Incoming {
  asset: string
  from: string
  amount: string
  at: string
  tx: string
  why?: 'refund' | 'bought' | 'swapped' | 'payout'
  refundOf?: string | null
}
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
  link?: string
}
export interface PayRequest {
  id: string
  to: string
  asset: Asset
  amount: string | null
  memo: string | null
  status: string
}
export interface Deposit {
  address: string
  memo: string
  muxed: string
}
export interface Bank {
  name: string
  code: string
}
export interface CashoutOptions {
  enabled: boolean
  reason?: string
  banks: Bank[]
  rate: number | null
  feeBps: number
  feeMinUsdc?: number
}
export interface CashoutOrder {
  id: string
  amountNgn: string
  amountUsdc: string
  bank: { name: string; accountLast4: string; accountName: string }
  status: 'awaiting_deposit' | 'converting' | 'deposited' | 'processing' | 'success' | 'refund_due' | 'refunding' | 'refunded' | 'failed' | 'expired'
  from?: { chain: string; asset: string; amount: string } | null
  error: string | null
  deadline: string
  createdAt: string
}
export interface OnrampOptions {
  enabled: boolean
  reason?: string
  rate: number | null
  partnerFee?: { ngn: number; bps: number }
  feeBps: number
  minNgn: number
  maxNgn: number
}
export interface OnrampOrder {
  id: string
  feeUsdc: string
  deliverUsdc: string
  amountNgn: string
  payTo: { bank: string; accountNumber: string; accountName: string }
  expiresAt: string
  status: 'awaiting_payment' | 'processing' | 'received' | 'delivered' | 'failed' | 'expired' | 'refunding' | 'refunded'
  error: string | null
  createdAt: string
}
export interface BillProduct {
  id: string
  category: BillCategory
  name: string
  provider: string
  amountNgn: number | null
  customer: 'phone' | 'meter' | 'smartcard'
}
export type BillCategory = 'airtime' | 'data' | 'electricity' | 'tv'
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
  createdAt: string
}
export interface SwapQuote {
  fee: string
  feeBps: number
  amountOut: string
  minOut: string
  price: number
  deadline: number
}
