/**
 * Klyro ID on the client: reading "victor@klyro" out of what someone typed, and the calls behind the ID page, Receive
 * and Send. The server decides what is free, what is premium and which address an ID stands for; nothing here does.
 */
import { call, confirmFresh, ensureSignedIn, myAddress, StellarError, type DepositInfo, type ReceiveOrder, type ReceiveSource } from './stellar'

/** The link anyone can pay from, with any wallet. A 12-character name gets an @: a payment request's id is that long. */
export const payUrl = (name: string) => `${location.origin}/pay/${name.length === 12 ? '@' : ''}${name}`
export const fullId = (name: string) => `${name}@klyro`
/** "@Victor", "victor@klyro" → "victor". */
export const bareName = (s: string) => s.trim().toLowerCase().replace(/^@/, '').replace(/@klyro$/, '')
/** Written so it can only be a Klyro ID (with an @): never a contact's name or an address. */
export const isTypedId = (s: string) => /^(@[a-z0-9_]{3,20}|@?[a-z0-9_]{3,20}@klyro)$/i.test(s.trim())

export interface IdNetwork {
  id: string
  name: string
  assets: string[]
  addressType: 'contract' | 'account'
}
export interface MyNetwork extends IdNetwork {
  on: boolean
  /** Stellar: the account itself, always on. */
  locked: boolean
  paused: boolean
  address: string | null
  state: 'ready' | 'not_set_up' | 'unreachable'
}
export interface MyId {
  id: { id: string; name: string; tier: 'standard' | 'premium'; status: 'active' | 'suspended'; linkOpen: boolean; since: string; expiresAt: string | null; renewalUsdc: string | null } | null
  networks: MyNetwork[]
  business: boolean
  forwarding: { id: string; until: string }[]
  openOrder: { id: string; name: string; kind: 'buy' | 'renew'; months: number; priceUsdc: string; expiresAt: string } | null
  changesLeft: number
  graceDays: number
  holdDays: number
}
export interface IdCard {
  id: string
  name: string
  was: string | null
  address: string
  tier: 'standard' | 'premium'
  networks: IdNetwork[]
  business: { name: string; category: string; website: string | null; logoUrl: string | null } | null
}
/** What the public payment page needs to know about one network. */
export interface PayNetwork extends IdNetwork {
  chainId: number | null
  tokens: Record<string, string>
}
export interface PayPage {
  id: string
  name: string
  was: string | null
  business: IdCard['business']
  networks: PayNetwork[]
  convert: { available: boolean; sources: ReceiveSource[]; feeBps: number; flatUsdc: number }
}
export interface PayAddress {
  address: string
  networkName: string
  /** Stellar: Klyro's deposit account and this wallet's memo, for wallets that can't pay a contract. */
  deposit: DepositInfo | null
}
export interface PremiumName {
  name: string
  id: string
  yearlyUsdc: string
}

/** Runs a change the server only allows moments after a passkey check, asking for one when it says so. */
export async function confirmed<T>(f: (address: string) => Promise<T>): Promise<T> {
  await ensureSignedIn()
  const address = myAddress()
  if (!address) throw new Error('Your wallet is still being set up.')
  try {
    return await f(address)
  } catch (e) {
    if (!(e instanceof StellarError) || e.code !== 'confirm_identity') throw e
    await confirmFresh()
    return f(address)
  }
}

const base = (address: string) => `/v1/stellar/accounts/${address}/id`
export const ids = {
  card: (name: string) => call<IdCard>('GET', `/v1/ids/${encodeURIComponent(bareName(name))}`),
  mine: (address: string) => call<MyId>('GET', base(address), undefined, true),
  claim: (address: string, name: string, networks: string[] | undefined, replace: boolean) => confirmed(() => call<MyId>('POST', base(address), { name, networks, replace }, true)),
  giveUp: (address: string) => confirmed(() => call<MyId>('DELETE', base(address), undefined, true)),
  setNetworks: (address: string, networks: string[]) => confirmed(() => call<MyId>('PUT', `${base(address)}/networks`, { networks }, true)),
  setLink: (address: string, open: boolean) => confirmed(() => call<MyId>('PUT', `${base(address)}/link`, { open }, true)),
  /** The public payment page: no sign-in. */
  payPage: (name: string) => call<PayPage>('GET', `/v1/ids/${encodeURIComponent(bareName(name))}/pay`),
  payAddress: (name: string, network: string, asset: string) => call<PayAddress>('GET', `/v1/ids/${encodeURIComponent(name)}/pay/${network}?asset=${encodeURIComponent(asset)}`),
  convert: (name: string, body: { sourceAsset: string; amount?: string; refundTo: string }) => call<{ order: ReceiveOrder }>('POST', `/v1/ids/${encodeURIComponent(name)}/pay/convert`, body),
  payOrder: (id: string) => call<{ order: ReceiveOrder }>('GET', `/v1/pay-orders/${encodeURIComponent(id)}`),
  /** The address an ID stands for on one network. Asked for each payment: it can change. */
  resolve: async (address: string, name: string, network: string, asset?: string) => {
    await ensureSignedIn()
    return call<{ id: string; name: string; was: string | null; network: string; networkName: string; assets: string[]; tokens?: Record<string, string>; address: string }>(
      'GET',
      `${base(address)}/resolve?${new URLSearchParams({ name: bareName(name), network, ...(asset ? { asset } : {}) })}`,
      undefined,
      true,
    )
  },
  premium: (address: string, q: string) => call<{ items: PremiumName[]; prices: { three: string; four: string; word: string } }>('GET', `${base(address)}/premium${q ? `?q=${encodeURIComponent(q)}` : ''}`, undefined, true),
  cancelOrder: (address: string, id: string) => call<{ ok: true }>('POST', `${base(address)}/orders/${encodeURIComponent(id)}/cancel`, {}, true),
  history: (address: string) => call<{ items: { id: string; name: string; action: string; detail: Record<string, unknown> | null; at: string }[] }>('GET', `${base(address)}/history`, undefined, true),
}

/* ------------------------------------------------ the wallet an ID paid last time, on this device */

const SEEN = 'klyro.idPaid'
const seen = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? '{}')
  } catch {
    return {}
  }
}
/** True when this device has paid this ID before and it now belongs to a different wallet. */
export const idMoved = (name: string, address: string) => {
  const was = seen()[bareName(name)]
  return !!was && was !== address
}
export const rememberId = (name: string, address: string) => localStorage.setItem(SEEN, JSON.stringify({ ...seen(), [bareName(name)]: address }))
