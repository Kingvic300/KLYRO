/**
 * Checks, on the user's device, that a Stellar payload the server asks a passkey (or session key) to
 * sign authorizes the action the user asked for, and nothing more.
 *
 * The server prepares an action and returns the Soroban authorization entry plus the 32-byte payload
 * to sign. Before signing, the client:
 *
 *   1. recomputes the payload from the entry (sha256 of the HashIdPreimage, as the network does) and
 *      refuses if it differs: the signature then authorizes exactly the decoded invocation;
 *   2. checks the entry's credentials are this account's;
 *   3. decodes every call the invocation authorizes (an `execute` batch is expanded) and checks it
 *      against the action the client itself sent to the server, not an echo from the server;
 *   4. lets through only extra token transfers to Klyro's fee address (pinned by the app, not the
 *      server), capped per token.
 *
 * What this does not check: the swap router's identity (any contract may be named; it can only spend
 * the authorized amount) and the network fee, which the paymaster pays outside this signature.
 */
import { Address, Asset, Networks, StrKey, hash, xdr } from '@stellar/stellar-sdk/base'
import { p256 } from '@noble/curves/nist.js'

export type StellarNetworkName = 'mainnet' | 'testnet'

/** The action the client asked the server to prepare (the shape `/v1/stellar/prepare` takes). */
export type StellarIntent =
  | { type: 'transfer'; asset: string; to: string; amount: string; memo?: string }
  | { type: 'batch'; transfers: { asset: string; to: string; amount: string }[] }
  | { type: 'swap'; from: string; to: string; amount: string; minOut: string; deadline?: number; quoteId?: string }
  | { type: 'approve'; asset: string; spender: string; amount: string }
  | { type: 'set_limit'; asset: string; perTx: string; daily: string }
  | { type: 'remove_limit'; asset: string }
  | { type: 'set_allowlist'; on: boolean }
  | { type: 'allow'; address: string; label?: string }
  | { type: 'disallow'; address: string }
  | { type: 'lock' }
  | { type: 'unlock' }
  | { type: 'add_passkey'; publicKey: string; credentialId?: string; label?: string }
  | { type: 'remove_passkey'; publicKey: string }
  | { type: 'create_session'; sessionKey: string; asset: string; limit: string; expiresAt: number; recipient?: string | null; label?: string }
  | { type: 'revoke_session'; sessionKey: string }
  | { type: 'set_recovery'; guardians: string[]; threshold: number; timelockSecs: number }
  | { type: 'cancel_recovery' }
  | { type: 'guardian_approve'; ward: string; newKey: string }
  | { type: 'upgrade'; wasmHash: string }

export interface StellarCheck {
  /** base64 XDR of the SorobanAuthorizationEntry the server prepared. */
  entry: string
  /** The 32 bytes the server asks to be signed. */
  payload: Uint8Array
  /** The Klyro account (C…) that signs. */
  account: string
  action: StellarIntent
  network: StellarNetworkName
  /**
   * Klyro's fee address, from a source the server does not control (the app's build). Every outflow
   * that is not the action itself must go there. Null: no such outflow is allowed.
   */
  feeCollector: string | null
  /** USDC issuer; defaults to Circle's on the network. */
  usdcIssuer?: string
  /** The last ledger the signature is valid for, as prepare returned it (the entry carries the simulation's). */
  validUntil?: number
}

export interface Outflow {
  asset: string
  to: string
  /** Decimal amount (7 decimals). */
  amount: string
}

export interface StellarCheckResult {
  /** Every token transfer out of the account that the signature allows. */
  outflows: Outflow[]
  /** The ones that are not the action itself: fees, or a payment Klyro carries out (a new account). */
  fees: Outflow[]
}

export class PayloadMismatch extends Error {
  readonly code = 'payload_mismatch'
  constructor(reason: string) {
    super(`This request does not match what you asked for (${reason}). Nothing was signed.`)
  }
}

export const CIRCLE_USDC_ISSUER: Record<StellarNetworkName, string> = {
  mainnet: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  testnet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
}

const DECIMALS = 7
/** Fees a signature may carry on top of the action: a flat part plus 1% of the action's amount. */
const FLAT_FEE_CAP: Record<string, bigint> = { USDC: 10_000_000n, XLM: 100_000_000n }
const PCT_FEE_CAP_BPS = 100n

const fail = (reason: string): never => {
  throw new PayloadMismatch(reason)
}

export function toUnits(amount: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(amount)) fail(`bad amount ${amount}`)
  const [w, f = ''] = amount.split('.')
  if (f.length > DECIMALS) fail(`too many decimals in ${amount}`)
  return BigInt(w) * 10n ** BigInt(DECIMALS) + BigInt((f + '0'.repeat(DECIMALS)).slice(0, DECIMALS))
}
export function fromUnits(v: bigint): string {
  const s = (v < 0n ? -v : v).toString().padStart(DECIMALS + 1, '0')
  const f = s.slice(-DECIMALS).replace(/0+$/, '')
  return `${v < 0n ? '-' : ''}${s.slice(0, -DECIMALS)}${f ? '.' + f : ''}`
}

const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

function fromB64(s: string): Uint8Array {
  const t = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

/** A P-256 key, compressed (33) or not (65), as the 65-byte SEC1 form the account stores. */
function uncompressedKey(b64: string): Uint8Array {
  const k = fromB64(b64)
  return k.length === 65 ? k : p256.Point.fromBytes(k).toBytes(false)
}

interface Call {
  contract: string
  fn: string
  args: xdr.ScVal[]
}

const addrOf = (v: xdr.ScVal | undefined): string => {
  if (!v || v.type !== 'scvAddress') return fail('expected an address')
  return Address.fromScAddress(v.address).toString()
}
const i128Of = (v: xdr.ScVal | undefined): bigint => {
  if (!v || v.type !== 'scvI128') return fail('expected an amount')
  return BigInt.asIntN(128, (BigInt.asUintN(64, v.i128.hi) << 64n) | BigInt.asUintN(64, v.i128.lo))
}
const bytesOf = (v: xdr.ScVal | undefined): Uint8Array => {
  if (!v || v.type !== 'scvBytes') return fail('expected bytes')
  return new Uint8Array(v.bytes.value)
}
const u64Of = (v: xdr.ScVal | undefined): bigint => {
  if (!v || v.type !== 'scvU64') return fail('expected a u64')
  return BigInt(v.u64)
}
const u32Of = (v: xdr.ScVal | undefined): number => {
  if (!v || v.type !== 'scvU32') return fail('expected a u32')
  return v.u32
}
const vecOf = (v: xdr.ScVal | undefined): xdr.ScVal[] => {
  if (!v || v.type !== 'scvVec') return fail('expected a list')
  return v.vec ?? []
}

/** One `Call { contract, func, args }` of an `execute` batch (a contracttype struct: a symbol-keyed map). */
function batchCall(v: xdr.ScVal): Call {
  if (v.type !== 'scvMap') return fail('bad batch call')
  const m = new Map((v.map ?? []).map((e) => [e.key.type === 'scvSymbol' ? e.key.sym.toString() : '', e.val]))
  const fn = m.get('func')
  if (!fn || fn.type !== 'scvSymbol') return fail('bad batch call')
  return { contract: addrOf(m.get('contract')), fn: fn.sym.toString(), args: vecOf(m.get('args')) }
}

/** Every call the invocation tree authorizes, with `execute` batches on the account expanded. */
function flatten(inv: xdr.SorobanAuthorizedInvocation, account: string, out: Call[] = []): Call[] {
  const f = inv.function
  if (f.type !== 'sorobanAuthorizedFunctionTypeContractFn') return fail('it would create a contract')
  const c = f.contractFn
  const call = { contract: Address.fromScAddress(c.contractAddress).toString(), fn: c.functionName.toString(), args: c.args }
  if (call.contract === account && call.fn === 'execute') {
    if (call.args.length !== 1) fail('bad batch')
    for (const v of vecOf(call.args[0])) out.push(batchCall(v))
  } else out.push(call)
  for (const s of inv.subInvocations) flatten(s, account, out)
  return out
}

function tokenId(asset: string, network: StellarNetworkName, usdcIssuer: string): string {
  const passphrase = network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET
  if (asset === 'XLM') return Asset.native().contractId(passphrase)
  if (asset === 'USDC') return new Asset('USDC', usdcIssuer).contractId(passphrase)
  if (StrKey.isValidContract(asset)) return asset
  return fail(`unknown asset ${asset}`)
}

/** The signing address and its credentials (V1, or V2 which also binds the address). */
function addressCredentials(entry: xdr.SorobanAuthorizationEntry) {
  const c = entry.credentials
  if (c.type === 'sorobanCredentialsAddress') return { v2: false, creds: c.address }
  if (c.type === 'sorobanCredentialsAddressV2') return { v2: true, creds: c.addressV2 }
  return fail('not signed by an address')
}

/** Recomputes the Soroban authorization payload for `entry` on `network`, as the network does. */
export function stellarAuthPayload(entry: xdr.SorobanAuthorizationEntry, network: StellarNetworkName, validUntil?: number): Uint8Array {
  const { v2, creds } = addressCredentials(entry)
  const networkId = new xdr.Hash(hash(network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET))
  const common = { networkId, nonce: creds.nonce, signatureExpirationLedger: validUntil ?? creds.signatureExpirationLedger, invocation: entry.rootInvocation }
  const preimage = v2
    ? xdr.HashIdPreimage.envelopeTypeSorobanAuthorizationWithAddress(new xdr.HashIdPreimageSorobanAuthorizationWithAddress({ ...common, address: creds.address }))
    : xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(new xdr.HashIdPreimageSorobanAuthorization(common))
  return hash(preimage.toXdr())
}

/** Throws PayloadMismatch unless signing `payload` authorizes exactly `action` (plus capped fees). */
export function checkStellarPayload(input: StellarCheck): StellarCheckResult {
  const { account, action, network } = input
  const usdcIssuer = input.usdcIssuer ?? CIRCLE_USDC_ISSUER[network]
  let entry: xdr.SorobanAuthorizationEntry
  try {
    entry = xdr.SorobanAuthorizationEntry.fromXdr(input.entry, 'base64')
  } catch {
    return fail('unreadable authorization')
  }
  if (!equalBytes(stellarAuthPayload(entry, network, input.validUntil), input.payload)) fail('payload does not match the transaction')
  if (Address.fromScAddress(addressCredentials(entry).creds.address).toString() !== account) fail('another account would sign')

  const token = (asset: string) => tokenId(asset, network, usdcIssuer)
  const symbolOf = (contract: string) => (contract === token('USDC') ? 'USDC' : contract === token('XLM') ? 'XLM' : contract)

  const outflows: { token: string; to: string; amount: bigint }[] = []
  const selfCalls: Call[] = []
  const otherCalls: Call[] = []
  const approvals: { token: string; spender: string; amount: bigint }[] = []
  for (const c of flatten(entry.rootInvocation, account)) {
    if (c.contract === account) selfCalls.push(c)
    else if (c.fn === 'transfer') {
      if (c.args.length !== 3) fail('bad transfer')
      if (addrOf(c.args[0]) !== account) fail('a transfer from another address')
      const amount = i128Of(c.args[2])
      if (amount <= 0n) fail('a transfer of nothing')
      outflows.push({ token: c.contract, to: addrOf(c.args[1]), amount })
    } else if (c.fn === 'approve') {
      if (addrOf(c.args[0]) !== account) fail('an approval from another address')
      approvals.push({ token: c.contract, spender: addrOf(c.args[1]), amount: i128Of(c.args[2]) })
    } else if (['burn', 'burn_from', 'transfer_from', 'set_admin', 'mint', 'clawback'].includes(c.fn)) fail(`an unexpected ${c.fn}`)
    else otherCalls.push(c)
  }

  // What the action itself moves: per token, per recipient. A swap's input goes to the pool (any address).
  const expected = new Map<string, bigint>()
  const expect = (tok: string, to: string, amount: bigint) => expected.set(`${tok}|${to}`, (expected.get(`${tok}|${to}`) ?? 0n) + amount)
  let swapSpend: { token: string; amount: bigint } | null = null
  const settings = ['set_limit', 'remove_limit', 'set_allowlist', 'allow', 'disallow', 'lock', 'unlock', 'add_passkey', 'remove_passkey', 'create_session', 'revoke_session', 'set_recovery', 'cancel_recovery', 'upgrade']

  if (settings.includes(action.type)) {
    if (selfCalls.length !== 1 || otherCalls.length || approvals.length || outflows.length) fail('it does more than this one change')
    checkSetting(selfCalls[0], action, token)
  } else {
    if (selfCalls.length) fail(`it would change account settings (${selfCalls.map((c) => c.fn).join(', ')})`)
    switch (action.type) {
      case 'transfer':
        if (otherCalls.length || approvals.length) fail('it calls other contracts')
        expect(token(action.asset), action.to, toUnits(action.amount))
        break
      case 'batch':
        if (otherCalls.length || approvals.length) fail('it calls other contracts')
        for (const t of action.transfers) expect(token(t.asset), t.to, toUnits(t.amount))
        break
      case 'swap': {
        if (approvals.length || otherCalls.length !== 1) fail('it is not one swap')
        const s = otherCalls[0]
        if (s.fn !== 'swap_exact_tokens_for_tokens' || s.args.length !== 5) fail('it is not a swap')
        const amountIn = i128Of(s.args[0])
        if (amountIn <= 0n || amountIn > toUnits(action.amount)) fail('the swap amount changed')
        if (i128Of(s.args[1]) < toUnits(action.minOut)) fail('the minimum received changed')
        const path = vecOf(s.args[2]).map(addrOf)
        if (path.length !== 2 || path[0] !== token(action.from) || path[1] !== token(action.to)) fail('the swap pair changed')
        if (addrOf(s.args[3]) !== account) fail('the swap pays someone else')
        swapSpend = { token: token(action.from), amount: amountIn }
        expected.set(`${token(action.from)}|*`, toUnits(action.amount))
        break
      }
      case 'approve': {
        if (otherCalls.length || approvals.length !== 1) fail('it is not one approval')
        const a = approvals[0]
        if (a.token !== token(action.asset) || a.spender !== action.spender || a.amount !== toUnits(action.amount)) fail('the approval changed')
        break
      }
      case 'guardian_approve': {
        if (approvals.length || otherCalls.length !== 1) fail('it is not one guardian approval')
        const g = otherCalls[0]
        if (g.contract !== action.ward || g.fn !== 'approve_recovery' || g.args.length !== 2) fail('it is not this guardian approval')
        if (addrOf(g.args[0]) !== account || !equalBytes(bytesOf(g.args[1]), uncompressedKey(action.newKey))) fail('the recovery key changed')
        break
      }
      default:
        fail(`unsupported action ${(action as { type: string }).type}`)
    }
  }

  // The swap's own input (to the pool), taken once.
  const rest = [...outflows]
  if (swapSpend) {
    const i = rest.findIndex((o) => o.token === swapSpend!.token && o.amount === swapSpend!.amount)
    if (i < 0) fail('the swap input is missing')
    rest.splice(i, 1)
  }
  // Group by (token, recipient). A recipient of the action may get up to its amount (less when an app's
  // fee comes out of it); any other recipient is the fee address, and there is at most one.
  const groups = new Map<string, bigint>()
  for (const o of rest) groups.set(`${o.token}|${o.to}`, (groups.get(`${o.token}|${o.to}`) ?? 0n) + o.amount)
  const fees: Outflow[] = []
  const feeTo = input.feeCollector
  for (const [k, amount] of groups) {
    const [tok, to] = k.split('|')
    const want = expected.get(k)
    if (want !== undefined && amount <= want) continue
    if (to !== feeTo) fail(want === undefined ? `money would go to ${to}, which you did not choose` : `more than asked goes to ${to}`)
    fees.push({ asset: symbolOf(tok), to, amount: fromUnits(amount - (want ?? 0n)) })
  }
  // Fees are capped per token: a flat part plus 1% of what the action itself moves in that token.
  const spent = new Map<string, bigint>()
  for (const o of outflows) spent.set(o.token, (spent.get(o.token) ?? 0n) + o.amount)
  for (const [tok, total] of spent) {
    let base = 0n
    for (const [k, v] of expected) if (k.startsWith(`${tok}|`)) base += v
    const cap = base + (FLAT_FEE_CAP[symbolOf(tok)] ?? 0n) + (base * PCT_FEE_CAP_BPS) / 10_000n
    if (total > cap) fail(`${fromUnits(total)} ${symbolOf(tok)} would leave the account`)
  }
  return { outflows: outflows.map((o) => ({ asset: symbolOf(o.token), to: o.to, amount: fromUnits(o.amount) })), fees }
}

function checkSetting(c: Call, action: StellarIntent, token: (a: string) => string) {
  if (c.fn !== action.type) fail(`it would ${c.fn.replace(/_/g, ' ')} instead`)
  const n = (k: number) => {
    if (c.args.length !== k) fail(`bad ${c.fn}`)
  }
  switch (action.type) {
    case 'set_limit':
      n(3)
      if (addrOf(c.args[0]) !== token(action.asset) || i128Of(c.args[1]) !== toUnits(action.perTx) || i128Of(c.args[2]) !== toUnits(action.daily)) fail('the limit changed')
      return
    case 'remove_limit':
      n(1)
      if (addrOf(c.args[0]) !== token(action.asset)) fail('another token')
      return
    case 'set_allowlist':
      n(1)
      if (c.args[0].type !== 'scvBool' || c.args[0].b !== action.on) fail('the allowlist setting changed')
      return
    case 'allow':
    case 'disallow':
      n(1)
      if (addrOf(c.args[0]) !== action.address) fail('another address')
      return
    case 'lock':
    case 'unlock':
    case 'cancel_recovery':
      n(0)
      return
    case 'add_passkey':
    case 'remove_passkey':
      n(1)
      if (!equalBytes(bytesOf(c.args[0]), uncompressedKey(action.publicKey))) fail('another passkey')
      return
    case 'create_session': {
      n(5)
      if (!equalBytes(bytesOf(c.args[0]), StrKey.decodeEd25519PublicKey(action.sessionKey))) fail('another session key')
      if (addrOf(c.args[1]) !== token(action.asset) || i128Of(c.args[2]) !== toUnits(action.limit) || u64Of(c.args[3]) !== BigInt(action.expiresAt)) fail('the session terms changed')
      const r = c.args[4]
      const recipient = r.type === 'scvVoid' ? null : addrOf(r)
      if (recipient !== (action.recipient ?? null)) fail('the session recipient changed')
      return
    }
    case 'revoke_session':
      n(1)
      if (!equalBytes(bytesOf(c.args[0]), StrKey.decodeEd25519PublicKey(action.sessionKey))) fail('another session key')
      return
    case 'set_recovery': {
      n(3)
      const g = vecOf(c.args[0]).map(addrOf)
      if (g.length !== action.guardians.length || g.some((x, i) => x !== action.guardians[i])) fail('the guardians changed')
      if (u32Of(c.args[1]) !== action.threshold || u64Of(c.args[2]) !== BigInt(action.timelockSecs)) fail('the recovery terms changed')
      return
    }
    case 'upgrade': {
      n(1)
      const h = bytesOf(c.args[0])
      const want = action.wasmHash.toLowerCase()
      if (Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('') !== want) fail('another contract version')
      return
    }
  }
}
