/**
 * Gno.land: reading the chain, and sending transactions signed with a key the caller holds. No passkey and no
 * DOM here, so it runs against a local node in scripts as well as in the app.
 */
import './gnoBuffer'
import { decodeTxMessages, GnoJSONRPCProvider, GnoWallet, MsgSend } from '@gnolang/gno-js-client'
import { base64ToUint8Array, TransactionEndpoint } from '@gnolang/tm2-js-client'
import { ripemd160 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { ed25519 } from '@noble/curves/ed25519.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { base58, base64, bech32 } from '@scure/base'

export interface GnoNet {
  rpc: string
  /** gnoweb, where a payment request can be seen and paid by anyone. */
  web: string
  /** The paylink realm, `gno.land/r/<address>/paylink`, or '' when this deployment has none. */
  realm: string
}

/**
 * Fees in ugnot. Gno charges the whole fee offered, not the gas used, so these sit just above what each action
 * costs at the network's price of 1 ugnot per 1000 gas.
 */
export const FEE = { send: 5_000, call: 20_000, bridge: 60_000 }
const GAS = { send: 3_000_000n, call: 15_000_000n, bridge: 60_000_000n }
/** The most a realm call may lock as storage deposit. */
export const MAX_DEPOSIT = 500_000

export function gnoAddressOf(priv: Uint8Array): string {
  return bech32.encode('g', bech32.toWords(ripemd160(sha256(secp256k1.getPublicKey(priv, true)))))
}

export function isGnoAddress(value: string): boolean {
  const d = bech32.decodeUnsafe(value)
  return !!d && d.prefix === 'g' && bech32.fromWords(d.words).length === 20
}

/** "1.5" GNOT to 1500000 ugnot; null when not a positive amount with at most 6 decimals. */
export function toUgnot(text: string): number | null {
  const m = /^(\d{0,9})(?:\.(\d{0,6}))?$/.exec(text.trim())
  if (!m) return null
  const n = Number(m[1] || 0) * 1_000_000 + Number((m[2] ?? '').padEnd(6, '0'))
  return n > 0 ? n : null
}

export function gnotText(ugnot: number): string {
  return (ugnot / 1_000_000).toFixed(6).replace(/\.?0+$/, '')
}

const provider = (net: GnoNet) => GnoJSONRPCProvider.create(net.rpc)

export const gnoBalance = async (net: GnoNet, address: string) => (await provider(net)).getBalance(address, 'ugnot')

async function wallet(net: GnoNet, key: Uint8Array) {
  const w = await GnoWallet.fromPrivateKey(key.slice(), { addressPrefix: 'g' })
  w.connect(await provider(net))
  return w
}

const coins = (ugnot: number) => new Map([['ugnot', ugnot]])
const fee = (kind: keyof typeof FEE) => ({ gas_wanted: GAS[kind], gas_fee: `${FEE[kind]}ugnot` })

/** Tells `signed` a transaction's hash just before it is broadcast, so one whose answer is lost can still be followed. */
function announce(w: GnoWallet, signed: (hash: string) => void) {
  const p = w.getProvider()
  const broadcast = p.sendTransaction.bind(p)
  p.sendTransaction = ((tx: string, endpoint: TransactionEndpoint.BROADCAST_TX_COMMIT) => {
    signed(base64.encode(sha256(base64ToUint8Array(tx))))
    return broadcast(tx, endpoint)
  }) as typeof p.sendTransaction
}

/** A send that carries a memo, for an order that is matched by it. */
export async function gnoPayOrder(net: GnoNet, key: Uint8Array, to: string, ugnot: number, memo: string, signed: (hash: string) => void) {
  const w = await wallet(net, key)
  announce(w, signed)
  const value = MsgSend.encode({ from_address: await w.getAddress(), to_address: to, amount: `${ugnot}ugnot` }).finish()
  const tx = await w.signTransaction({ messages: [{ type_url: '/bank.MsgSend', value }], fee: fee('send'), memo, signatures: [] }, decodeTxMessages)
  await w.sendTransaction(tx, TransactionEndpoint.BROADCAST_TX_COMMIT)
}

/** Klyro's fee on a send: a second payment in the same transaction, so both happen or neither does. */
export interface GnoFee { address: string; ugnot: number }
/** The most this device will pay Klyro on one send, whatever the server says. */
const MOST_KLYRO = 1_000_000

/** Klyro's fee now, checked. No answer means no fee: it must never stop a send. */
export async function readGnoFee(api: string): Promise<GnoFee | null> {
  try {
    const r = (await (await fetch(`${api}/v1/gno/fee`, { signal: AbortSignal.timeout(8_000) })).json()) as { fee: { address: string; ugnot: string } | null }
    const ugnot = Number(r.fee?.ugnot)
    return r.fee && isGnoAddress(r.fee.address) && Number.isInteger(ugnot) && ugnot > 0 && ugnot <= MOST_KLYRO ? { address: r.fee.address, ugnot } : null
  } catch {
    return null
  }
}

/** Sends `ugnot`, and pays `klyro` when given. Two payments need more gas; the network fee stays the same. */
export async function gnoSend(net: GnoNet, key: Uint8Array, to: string, ugnot: number, klyro?: GnoFee | null): Promise<string> {
  const w = await wallet(net, key)
  if (klyro) {
    const from = await w.getAddress()
    const pay = (address: string, amount: number) => ({ type_url: '/bank.MsgSend', value: MsgSend.encode({ from_address: from, to_address: address, amount: `${amount}ugnot` }).finish() })
    const tx = await w.signTransaction({ messages: [pay(to, ugnot), pay(klyro.address, klyro.ugnot)], fee: { ...fee('send'), gas_wanted: 5_000_000n }, memo: '', signatures: [] }, decodeTxMessages)
    return (await w.sendTransaction(tx, TransactionEndpoint.BROADCAST_TX_COMMIT)).hash
  }
  const r = await w.transferFunds(to, coins(ugnot), TransactionEndpoint.BROADCAST_TX_COMMIT, fee('send'))
  return r.hash
}

async function call(net: GnoNet, key: Uint8Array, func: string, args: string[], send?: number) {
  if (!net.realm) throw new Error('Payment requests are not available yet.')
  const w = await wallet(net, key)
  return w.callMethod(net.realm, func, args, TransactionEndpoint.BROADCAST_TX_COMMIT, send ? coins(send) : undefined, coins(MAX_DEPOSIT), fee('call'))
}

/** Opens a payment request and returns its number. */
export async function createRequest(net: GnoNet, key: Uint8Array, ugnot: number, note: string): Promise<number> {
  const r = await call(net, key, 'Create', [String(ugnot), note])
  const data = r.deliver_tx.ResponseBase.Data
  const id = /\((\d+) int\)/.exec(data ? atob(data) : '')?.[1]
  if (!id) throw new Error('The request was sent, but its number could not be read. Open the list on gno.land.')
  return Number(id)
}

export const payRequest = async (net: GnoNet, key: Uint8Array, id: number, ugnot: number) => (await call(net, key, 'Pay', [String(id)], ugnot)).hash
export const cancelRequest = async (net: GnoNet, key: Uint8Array, id: number) => (await call(net, key, 'Cancel', [String(id)])).hash

export interface GnoRequest {
  id: number
  status: 'open' | 'paid' | 'cancelled'
  ugnot: number
  creator: string
  note: string
}

export async function readRequest(net: GnoNet, id: number): Promise<GnoRequest | null> {
  const out = await (await provider(net)).evaluateExpression(net.realm, `Info(${Math.trunc(id)})`)
  // qeval answers `("open|5|g1…|note" string)`: the value is a quoted, escaped string.
  const quoted = /^\(("(?:[^"\\]|\\.)*") string\)/.exec(out.trim())?.[1]
  if (!quoted) throw new Error('Could not read that request.')
  const value = JSON.parse(quoted) as string
  if (!value) return null
  const [status, amount, creator, ...note] = value.split('|')
  return { id, status: status as GnoRequest['status'], ugnot: Number(amount), creator, note: note.join('|') }
}

/* ------------------------------------------------------------ to Solana */

/** Gno's official bridge (https://github.com/gnolang/bridges): its GNOT route, and Solana's number on it. */
const BRIDGE = 'gno.land/r/g1zdaz6sypk5tdsjc2fzsqrrn4ttn8qzmnl4waqp'
const SOLANA = 1399811149
/** The most a bridge send may lock as storage deposit. Real sends locked about 0.66 GNOT. */
export const BRIDGE_DEPOSIT = 1_500_000

export interface BridgeTerms {
  /** Set by the bridge's guardians: it takes no sends while true. */
  paused: boolean
  /** The bridge's flat fee, and the least and most one send may carry, in ugnot. */
  fee: number
  minimum: number
  maximum: number
}

/** The bridge's terms now, from its realm. Read again right before signing: a guardian can pause it at any time. */
export async function bridgeTerms(net: GnoNet, namespace = BRIDGE): Promise<BridgeTerms> {
  const p = await provider(net)
  const route = `${namespace}/hlgnot`
  const number = async (fn: string) => {
    const n = /^\((\d+) int64\)/.exec((await p.evaluateExpression(route, `${fn}()`)).trim())?.[1]
    if (!n) throw new Error("Could not read the bridge's terms.")
    return Number(n)
  }
  const flag = async () => {
    const b = /^\((true|false) bool\)/.exec((await p.evaluateExpression(`${namespace}/hlmailbox`, `Paused(${JSON.stringify(route)}, "sends")`)).trim())?.[1]
    if (!b) throw new Error("Could not read the bridge's terms.")
    return b === 'true'
  }
  const [paused, fee, minimum, maximum] = await Promise.all([flag(), number('Fee'), number('Minimum'), number('Maximum')])
  return { paused, fee, minimum, maximum }
}

/** A wallet address on Solana: 32 bytes on the curve, so never a token account or a program's address. */
export function isSolanaWallet(value: string): boolean {
  try {
    const bytes = base58.decode(value)
    if (bytes.length !== 32) return false
    ed25519.Point.fromBytes(bytes)
    return true
  } catch {
    return false
  }
}

/**
 * Sends `ugnot` to a Solana wallet, with the bridge's fee on top. `signed` gets the transaction's hash before it is
 * broadcast, so a send whose answer is lost can still be followed.
 */
export async function bridgeToSolana(net: GnoNet, key: Uint8Array, to: string, ugnot: number, reviewed: BridgeTerms, signed: (hash: string) => void, namespace = BRIDGE): Promise<string> {
  if (!isSolanaWallet(to)) throw new Error('That is not a Solana wallet address.')
  const now = await bridgeTerms(net, namespace)
  if (now.paused) throw new Error('The bridge has just paused sends. Nothing was sent.')
  if (now.fee !== reviewed.fee) throw new Error('The bridge changed its fee. Nothing was sent. Review it again.')
  if (ugnot < now.minimum || ugnot > now.maximum) throw new Error('The bridge does not take that amount now. Nothing was sent.')
  const w = await wallet(net, key)
  let hash = ''
  announce(w, (h) => signed((hash = h)))
  await w.callMethod(`${namespace}/hlgnot`, 'TransferRemote', [String(SOLANA), to, String(ugnot)], TransactionEndpoint.BROADCAST_TX_COMMIT, coins(ugnot + now.fee), coins(BRIDGE_DEPOSIT), fee('bridge'))
  return hash
}

export const requestLink = (net: GnoNet, id: number) => `${net.web}${net.realm.replace(/^gno\.land/, '')}:${id}`
