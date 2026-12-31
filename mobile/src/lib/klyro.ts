/** The server's routes this app uses, one line each. */
import { call } from './api'
import type { AccountState, Asset, BillCategory, BillOrder, BillProduct, CashoutOptions, CashoutOrder, Deposit, FarSend, Incoming, OnrampOptions, OnrampOrder, PayRequest, Prepared, Sent, StellarAction, SwapQuote, TimelineItem } from './types'
import type { Assertion } from './passkey'

const acct = (a: string) => `/v1/stellar/accounts/${a}`
const q = encodeURIComponent

export interface NetworkConfig {
  enabled: boolean
  network?: 'mainnet' | 'testnet'
  paymaster?: string
  usdcIssuer?: string
}

export const klyro = {
  config: () => call<NetworkConfig>('GET', '/v1/stellar/config'),
  state: (a: string) => call<AccountState>('GET', `${acct(a)}/state`),
  prepare: (account: string, action: StellarAction, requestId?: string) => call<Prepared>('POST', '/v1/stellar/prepare', { account, action, requestId, feeMode: 'auto', appFeeFrom: 'payment' }),
  submit: (id: string, publicKey: string, assertion: Assertion) => call<Sent>('POST', '/v1/stellar/submit', { id, publicKey, assertion }),

  timeline: (a: string) => call<{ items: TimelineItem[] }>('GET', `${acct(a)}/timeline?limit=100`, undefined, true),
  sends: (a: string) => call<{ items: FarSend[] }>('GET', `${acct(a)}/sends`, undefined, true),
  incoming: (a: string) => call<{ items: Incoming[] }>('GET', `${acct(a)}/incoming`),
  deposit: (a: string) => call<Deposit>('GET', `${acct(a)}/deposit`, undefined, true),

  /** Accounts on other networks and what they hold. Read only here. */
  accounts: () => call<{ accounts: { chain: string; network: string; address: string }[] }>('GET', '/v1/me/accounts', undefined, true),
  sui: (a: string) => call<{ balances: Record<string, string>; earlier: { balances: Record<string, string> }[] }>('GET', `${acct(a)}/sui`, undefined, true),
  suiConfig: () => call<{ enabled: boolean; network?: string }>('GET', '/v1/sui/config'),
  balancesOf: (chain: string, address: string) => call<{ holdings: { symbol: string; amount: number }[] }>('GET', `/v1/market/balances?chain=${chain}&address=${q(address)}`),

  prices: (ids: string[]) => call<Record<string, { usd: number; usd_24h_change?: number }>>('GET', `/v1/market/prices?ids=${ids.join(',')}`),
  ngn: () => call<{ rate: number }>('GET', '/v1/market/ngn'),

  findName: (name: string) => call<{ name: string; address: string; was?: string }>('GET', `/v1/stellar/usernames/${q(name)}`),
  nameOf: (a: string) => call<{ name: string | null }>('GET', `/v1/stellar/usernames?address=${a}`),
  findPhone: (a: string, phone: string) => call<{ address: string; name: string | null }>('GET', `${acct(a)}/phone-lookup?phone=${q(phone)}`, undefined, true),
  request: (id: string) => call<PayRequest>('GET', `/v1/stellar/pay/requests/${q(id)}`),
  merchant: (a: string) => call<{ merchant: { name: string; logoUrl: string | null } | null }>('GET', `/v1/stellar/merchants/lookup?address=${a}`),

  swapQuote: (from: Asset, to: Asset, amount: string) => call<SwapQuote>('GET', `/v1/stellar/swap/quote?from=${from}&to=${to}&amount=${q(amount)}&slippageBps=100`),

  cashoutOptions: () => call<CashoutOptions>('GET', '/v1/stellar/cashout/options'),
  verifyBank: (a: string, b: { bankCode: string; accountNumber: string }) => call<{ accountName: string }>('POST', `${acct(a)}/cashout/verify-bank`, b, true),
  cashout: (a: string, b: { bankCode: string; accountNumber: string; amountNgn: number }) => call<{ order: CashoutOrder; requestId: string; action: StellarAction }>('POST', `${acct(a)}/cashout`, b, true),
  cashoutPaid: (a: string, id: string, txHash: string) => call<{ order: CashoutOrder }>('POST', `${acct(a)}/cashout/${id}/deposit`, { txHash }, true),
  cancelCashout: (a: string, id: string) => call('POST', `${acct(a)}/cashout/${id}/cancel`, {}, true),
  cashouts: (a: string) => call<{ items: CashoutOrder[] }>('GET', `${acct(a)}/cashout`, undefined, true),

  buyOptions: () => call<OnrampOptions>('GET', '/v1/stellar/onramp/options'),
  customer: (a: string) => call<{ customer: { verified: boolean } | null }>('GET', `${acct(a)}/onramp/customer`, undefined, true),
  verifyNin: (a: string, b: { firstName: string; lastName: string; email: string; phone: string; nin: string; birthDate: string; bankCode: string; accountNumber: string }) =>
    call<{ verified: boolean; nameMatches: boolean; bankAccountName: string }>('POST', `${acct(a)}/onramp/customer`, b, true),
  buy: (a: string, amountNgn: number) => call<{ order: OnrampOrder }>('POST', `${acct(a)}/onramp`, { amountNgn }, true),
  buys: (a: string) => call<{ items: OnrampOrder[] }>('GET', `${acct(a)}/onramp`, undefined, true),
  /** Asks the naira partner about this one now, so it moves on as soon as the transfer lands. */
  buyStatus: (a: string, id: string) => call<{ order: OnrampOrder }>('GET', `${acct(a)}/onramp/${id}`, undefined, true),

  billCatalog: (c: BillCategory) => call<{ provider: string; ngnPerUsd: number; needsCustomer?: boolean; items: BillProduct[] }>('GET', `/v1/stellar/bills/catalog?category=${c}`),
  billCheck: (productId: string, customerId: string) => call<{ name: string }>('POST', '/v1/stellar/bills/verify', { productId, customerId }),
  bill: (a: string, b: { productId: string; customerId: string; amountNgn?: number }) => call<{ orderId: string; requestId: string; to: string; amountUsdc: string }>('POST', `${acct(a)}/bills`, b, true),
  bills: (a: string) => call<{ items: BillOrder[] }>('GET', `${acct(a)}/bills`, undefined, true),
  cancelBill: (a: string, id: string) => call('POST', `${acct(a)}/bills/${id}/cancel`, {}, true),

  handoff: (id: string) => call<{ status: string; device?: string }>('GET', `/v1/stellar/handoff/${q(id)}/info`),
  approveHandoff: (a: string, id: string, publicKey: string) => call<{ device: string }>('POST', `${acct(a)}/handoff/${q(id)}/approve`, { publicKey }, true),
}
