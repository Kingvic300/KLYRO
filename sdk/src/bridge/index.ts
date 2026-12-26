/**
 * Moving USDC between chains with Klyro: a client for /v1/bridge, and the parts it is built from. Klyro returns unsigned
 * transactions; the person's own wallet signs and sends them, so Klyro never holds the money.
 */
export * from './chains.js'
export * from './cctp.js'
export { associatedTokenAddress, PROGRAMS as SOLANA_PROGRAMS, USDC as SOLANA_USDC } from '../chain.js'

export interface BridgeRoute {
  from: string
  to: string
  speeds: ('standard' | 'fast')[]
  /** 'circle': native USDC over Circle CCTP. 'near': NEAR Intents, for the networks Circle doesn't serve. */
  via: 'circle' | 'near'
  /** 'automatic': arrives by itself. 'claim': someone submits the last step (see `claim`). */
  delivery: 'automatic' | 'claim'
}
export interface BridgeQuoteInput {
  from: string
  to: string
  /** USDC, as decimal text. */
  amount: string
  speed?: 'standard' | 'fast'
  /** Needed for Solana, where a first transfer to a wallet costs more. */
  recipient?: string
  /** Needed, with `recipient`, on a 'near' route. */
  sender?: string
}
export interface BridgeQuote {
  from: string
  to: string
  amount: string
  speed: 'standard' | 'fast'
  fees: { delivery: string; speed: string; klyro: string; total: string }
  recipientGets: string
  /** The least that can arrive. The same as `recipientGets` over Circle. */
  leastRecipientGets: string
  via: 'circle' | 'near'
  delivery: 'automatic' | 'claim'
  usualTime: string
  opensAccount: boolean
}
export type BridgeTx =
  | { kind: 'evm'; chainId: number; to: string; data: string; value: string }
  | { kind: 'stellar'; xdr: string; networkPassphrase: string }
  /** Base64 legacy transaction, already signed by its one-time account. Add the owner's signature within about a minute. */
  | { kind: 'solana'; transaction: string; lastValidBlockHeight: number }
  /** For Transaction.from() in the Sui SDK. */
  | { kind: 'sui'; json: string }
  /** A script transaction: `bytecode` with `arguments`, in order. */
  | { kind: 'aptos'; chainId: number; bytecode: string; arguments: { type: string; value: string }[] }
  /** An ordinary transfer of exactly `amount` USDC to `address`, with `memo` when there is one, before `expiresAt`. */
  | { kind: 'deposit'; chain: string; token: string; address: string; memo: string | null; amount: string; expiresAt: string }
export interface BridgeStep {
  id: 'approve' | 'burn' | 'deposit' | 'claim'
  description: string
  tx: BridgeTx
}
export interface BridgeTransfer {
  quote: BridgeQuote
  sender: string
  recipient: string
  /** Sign and send these in order. */
  steps: BridgeStep[]
  /** True when more is needed after these steps: send them, wait for them to land, then prepare again (Stellar's approval). */
  again: boolean
  /** What `status` takes. `id` is null over Circle: use the hash of the 'burn' transaction. */
  follow: { from: string; id: string | null }
}
export interface BridgeStatus {
  /** waiting: Circle has not signed yet. delivering: signed, on its way. delivered. claimable: call `claim`. failed: over Circle
   *  call `claim`; over NEAR see `reason`. refunded: it went back to the sender. */
  state: 'waiting' | 'delivering' | 'delivered' | 'claimable' | 'failed' | 'refunded'
  from: string
  to: string | null
  amount: string | null
  deliveryTx: string | null
  reason: string | null
}

export class KlyroBridge {
  private readonly api: string
  constructor(o: { apiUrl?: string } = {}) {
    this.api = (o.apiUrl ?? 'https://api.klyro.usestakesync.xyz').replace(/\/$/, '')
  }
  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(`${this.api}/v1/bridge${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const j = (await r.json().catch(() => ({}))) as T & { error?: string; code?: string }
    if (!r.ok) throw Object.assign(new Error(j.error ?? `Klyro answered ${r.status}`), { code: j.code ?? 'error', status: r.status })
    return j
  }
  async routes() {
    return (await this.req<{ routes: BridgeRoute[] }>('GET', '/routes')).routes
  }
  /** What it costs and what arrives. Nothing is opened. */
  async quote(q: BridgeQuoteInput) {
    return (await this.req<{ quote: BridgeQuote }>('POST', '/quote', q)).quote
  }
  /** The unsigned transactions. `maxFee` refuses it if fees rose above what you showed. */
  async prepare(t: BridgeQuoteInput & { sender: string; recipient: string; maxFee?: string }) {
    return (await this.req<{ transfer: BridgeTransfer }>('POST', '/transfers', t)).transfer
  }
  /** Where a transfer is, by `follow`: the chain it left and the hash of its burn, or 'near' and the id given. */
  async status(from: string, txHash: string) {
    return (await this.req<{ status: BridgeStatus }>('GET', `/transfers/${encodeURIComponent(from)}/${encodeURIComponent(txHash)}`)).status
  }
  /** The unsigned mint that finishes a transfer waiting on the far side. Anyone may send it; the money only goes to the recipient. */
  async claim(from: string, txHash: string, payer?: string) {
    return (await this.req<{ step: BridgeStep }>('POST', `/transfers/${encodeURIComponent(from)}/${encodeURIComponent(txHash)}/claim`, { payer })).step
  }
}
