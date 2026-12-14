/**
 * Checks a prepared Starknet action on the user's device before the passkey signs it (finding T-1,
 * docs/MULTICHAIN_PLAN.md §7). The server sends the calls with the payload; this recomputes
 * KlyroAccount::signing_hash over them and checks the calls do exactly what the person asked:
 *
 *   - transfers, batches, approvals and settings: the calls must equal the ones the action maps to,
 *     after at most one network-fee transfer of USDC to Klyro's fee address (payments only);
 *   - swaps: Klyro's swap fee in the sold token, approve(exchange, rest), then one multi_route_swap on
 *     the pinned AVNU exchange that sells exactly that, buys the asked token, pays this account, takes
 *     no integrator fee and gives back at least the minimum the person saw.
 *
 * Anything else throws PayloadMismatch. Pure: no network access, no Buffer (runs in the browser).
 */
import { p256 } from '@noble/curves/nist.js'
import { base64 } from '@scure/base'
import { keccak, poseidonHashMany } from '@scure/starknet'

export interface SnCall {
  to: string
  selector: string
  calldata: string[]
}

type Transfer = { asset: string; to: string; amount: string }
export type StarknetIntent =
  | ({ type: 'transfer' } & Transfer)
  | { type: 'batch'; transfers: Transfer[] }
  | { type: 'approve'; asset: string; spender: string; amount: string }
  | { type: 'swap'; from: string; to: string; amount: string; minOut: string }
  | { type: 'set_limit'; asset: string; perTx: string; daily: string }
  | { type: 'remove_limit'; asset: string }
  | { type: 'set_allowlist'; on: boolean }
  | { type: 'allow'; address: string }
  | { type: 'disallow'; address: string }
  | { type: 'lock' }
  | { type: 'unlock' }
  | { type: 'add_passkey'; publicKey: string }
  | { type: 'remove_passkey'; publicKey: string }
  | { type: 'create_session'; sessionKey: string; asset: string; limit: string; expiresAt: number; recipient?: string | null }
  | { type: 'revoke_session'; sessionKey: string }
  | { type: 'set_recovery'; guardians: string[]; threshold: number; timelockSecs: number }
  | { type: 'cancel_recovery' }
  | { type: 'guardian_approve'; ward: string; newKey: string }
  | { type: 'upgrade'; classHash: string }

export interface StarknetCheck {
  calls: SnCall[]
  /** The 32 bytes the passkey would sign. */
  payload: Uint8Array
  account: string
  network: 'sepolia' | 'mainnet'
  nonce: string | number | bigint
  expiresAt: number
  action: StarknetIntent
  /** Klyro's fee address (the relayer). Fees to anything else are refused. */
  feeCollector: string
  /** Testnet only: a USDC contract other than Circle's (a Klyro deployment may set its own). */
  usdc?: string
  /** For tests: the current time in seconds. */
  now?: number
}

export class PayloadMismatch extends Error {
  code = 'payload_mismatch'
  constructor(why: string) {
    super(`This request does not match what you asked for (${why}). Nothing was signed.`)
    this.name = 'PayloadMismatch'
  }
}

const fail = (why: string): never => {
  throw new PayloadMismatch(why)
}

const DOMAIN = BigInt('0x' + [...'KLYRO_SN_V1'].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''))
const CHAIN_ID = { sepolia: 0x534e5f5345504f4c4941n, mainnet: 0x534e5f4d41494en }
const STRK = 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn
const ETH = 0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7n
/** Circle's native USDC on Starknet. */
const USDC = { sepolia: 0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343n, mainnet: 0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fbn }
/** AVNU's exchange contracts (backend/src/gateway/avnu.ts). */
const EXCHANGE = { sepolia: 0x02c56e8b00dbe2a71e57472685378fc8988bba947e9a99b26a00fade2b4fe7c2n, mainnet: 0x04270219d365d6b017231b52e92b3fb5d7c8378b05e9abc97724537a80e93b0fn }
/** At most this much network fee in USDC (6 decimals) rides on a payment. */
const MAX_NETWORK_FEE = 1_000_000n
/** At most 1% of the sold amount as Klyro's swap fee (the server charges 0.2% by default). */
const MAX_SWAP_FEE_BPS = 100n
/** A prepared action lives 10 minutes on the server; allow some clock skew. */
const MAX_TTL_SECS = 15 * 60

const MASK_128 = (1n << 128n) - 1n
const big = (v: string | number | bigint) => {
  try {
    return BigInt(v)
  } catch {
    return fail('a value is not a number')
  }
}
export const selectorOf = (name: string) => keccak(new TextEncoder().encode(name))
const u256 = (v: bigint) => [v & MASK_128, v >> 128n]

export function hashCalls(calls: SnCall[]) {
  return poseidonHashMany(calls.map((c) => poseidonHashMany([big(c.to), big(c.selector), poseidonHashMany(c.calldata.map(big))])))
}
/** KlyroAccount::signing_hash, as bytes (what the passkey signs). */
export function starknetSigningHash(network: 'sepolia' | 'mainnet', account: string, nonce: bigint, expiresAt: bigint, calls: SnCall[]) {
  const h = poseidonHashMany([DOMAIN, CHAIN_ID[network], big(account), nonce, expiresAt, hashCalls(calls)])
  const hex = h.toString(16).padStart(64, '0')
  return Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
}

const toUnits = (s: string, decimals: number) => {
  if (!/^\d{1,40}(\.\d{1,18})?$/.test(s)) fail('an amount is not a decimal number')
  const [w, f = ''] = s.split('.')
  if (f.length > decimals) fail('an amount has too many decimal places')
  return BigInt(w!) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}

function keyCd(b64: string) {
  let raw: Uint8Array
  try {
    raw = base64.decode(b64)
  } catch {
    return fail('a passkey is not base64')
  }
  const p = p256.Point.fromBytes(raw)
  return [...u256(p.x), ...u256(p.y)]
}

/** Compares calls by value (addresses and numbers in any hex or decimal form). */
function same(a: SnCall, to: bigint, sel: bigint, calldata: bigint[]) {
  return big(a.to) === to && big(a.selector) === sel && a.calldata.length === calldata.length && a.calldata.every((x, i) => big(x) === calldata[i])
}

export function checkStarknetPayload(i: StarknetCheck): { calls: number; fee: bigint } {
  const now = i.now ?? Math.floor(Date.now() / 1000)
  if (!Number.isInteger(i.expiresAt) || i.expiresAt > now + MAX_TTL_SECS) fail('it stays valid too long')
  const account = big(i.account)
  const want = starknetSigningHash(i.network, i.account, big(i.nonce), BigInt(i.expiresAt), i.calls)
  if (i.payload.length !== 32 || !i.payload.every((b, k) => b === want[k])) fail('the payload is not the hash of these calls')

  const usdc = i.network === 'sepolia' && i.usdc ? big(i.usdc) : USDC[i.network]
  const tokens: Record<string, { contract: bigint; decimals: number }> = { STRK: { contract: STRK, decimals: 18 }, ETH: { contract: ETH, decimals: 18 }, USDC: { contract: usdc, decimals: 6 } }
  // A token by symbol, or a contract address (unknown contracts count 18 decimals, as on the server).
  const token = (s: string) => tokens[s.toUpperCase()] ?? (/^0x[0-9a-fA-F]{1,64}$/.test(s) ? (Object.values(tokens).find((t) => t.contract === big(s)) ?? { contract: big(s), decimals: 18 }) : fail(`unknown token ${s}`))
  const transfer = big(selectorOf('transfer'))
  const pay = (t: Transfer): [bigint, bigint, bigint[]] => {
    const tk = token(t.asset)
    return [tk.contract, transfer, [big(t.to), ...u256(toUnits(t.amount, tk.decimals))]]
  }
  const self = (fn: string, calldata: bigint[] = []): [bigint, bigint, bigint[]][] => [[account, big(selectorOf(fn)), calldata]]

  const a = i.action
  const canCarryFee = a.type === 'transfer' || a.type === 'batch' || a.type === 'approve' || a.type === 'swap'
  let calls = i.calls
  // At most one network fee, first, in USDC, to Klyro: payments only.
  let fee = 0n
  const first = calls[0]
  if (canCarryFee && first && big(first.to) === usdc && big(first.selector) === transfer && first.calldata.length === 3 && big(first.calldata[0]!) === big(i.feeCollector)) {
    const amt = big(first.calldata[1]!) + (big(first.calldata[2]!) << 128n)
    // A transfer of USDC to Klyro that the person asked for is not a fee.
    const asked = a.type === 'transfer' && token(a.asset).contract === usdc && big(a.to) === big(i.feeCollector)
    if (!asked) {
      if (amt > MAX_NETWORK_FEE) fail('the network fee is too high')
      fee = amt
      calls = calls.slice(1)
    }
  }

  let expected: [bigint, bigint, bigint[]][]
  switch (a.type) {
    case 'transfer':
      expected = [pay(a)]
      break
    case 'batch':
      expected = a.transfers.map(pay)
      break
    case 'approve': {
      const tk = token(a.asset)
      expected = [[tk.contract, big(selectorOf('approve')), [big(a.spender), ...u256(toUnits(a.amount, tk.decimals))]]]
      break
    }
    case 'swap':
      return { calls: i.calls.length, fee: fee + checkSwap(calls, a, i.network, account, big(i.feeCollector), token) }
    case 'set_limit': {
      const tk = token(a.asset)
      expected = self('set_limit', [tk.contract, ...u256(toUnits(a.perTx, tk.decimals)), ...u256(toUnits(a.daily, tk.decimals))])
      break
    }
    case 'remove_limit':
      expected = self('remove_limit', [token(a.asset).contract])
      break
    case 'set_allowlist':
      expected = self('set_allowlist', [a.on ? 1n : 0n])
      break
    case 'allow':
    case 'disallow':
      expected = self(a.type, [big(a.address)])
      break
    case 'lock':
    case 'unlock':
    case 'cancel_recovery':
      expected = self(a.type)
      break
    case 'add_passkey':
    case 'remove_passkey':
      expected = self(a.type, keyCd(a.publicKey))
      break
    case 'create_session': {
      const tk = token(a.asset)
      expected = self('create_session', [big(a.sessionKey), tk.contract, ...u256(toUnits(a.limit, tk.decimals)), BigInt(a.expiresAt), a.recipient ? big(a.recipient) : 0n])
      break
    }
    case 'revoke_session':
      expected = self('revoke_session', [big(a.sessionKey)])
      break
    case 'set_recovery':
      expected = self('set_recovery', [BigInt(a.guardians.length), ...a.guardians.map(big), BigInt(a.threshold), BigInt(a.timelockSecs)])
      break
    case 'guardian_approve':
      expected = [[big(a.ward), big(selectorOf('approve_recovery')), keyCd(a.newKey)]]
      break
    case 'upgrade':
      expected = self('upgrade', [big(a.classHash)])
      break
    default:
      return fail('this kind of request cannot be checked')
  }
  if (calls.length !== expected.length || !calls.every((c, k) => same(c, ...expected[k]!))) fail('the calls are not the ones asked for')
  return { calls: i.calls.length, fee }
}

/** [Klyro's swap fee], approve(exchange, rest), multi_route_swap(...): returns the swap fee. */
function checkSwap(calls: SnCall[], a: Extract<StarknetIntent, { type: 'swap' }>, network: 'sepolia' | 'mainnet', account: bigint, feeCollector: bigint, token: (s: string) => { contract: bigint; decimals: number }) {
  const from = token(a.from)
  const to = token(a.to)
  const sold = toUnits(a.amount, from.decimals)
  const exchange = EXCHANGE[network]
  let rest = calls
  let swapFee = 0n
  const head = rest[0]
  if (rest.length === 3 && head && big(head.to) === from.contract && big(head.selector) === big(selectorOf('transfer')) && head.calldata.length === 3 && big(head.calldata[0]!) === feeCollector) {
    swapFee = big(head.calldata[1]!) + (big(head.calldata[2]!) << 128n)
    if (swapFee * 10_000n > sold * MAX_SWAP_FEE_BPS) fail('the swap fee is too high')
    rest = rest.slice(1)
  }
  if (rest.length !== 2) fail('the swap has unexpected calls')
  const [approve, swap] = rest as [SnCall, SnCall]
  const amountIn = sold - swapFee
  if (!same(approve, from.contract, big(selectorOf('approve')), [exchange, ...u256(amountIn)])) fail('the swap approves something else')
  if (big(swap.to) !== exchange || big(swap.selector) !== big(selectorOf('multi_route_swap'))) fail('the swap goes to an unknown exchange')
  const d = swap.calldata.map(big)
  // sell_token, sell_amount (u256), buy_token, buy_amount (u256), buy_min_amount (u256), beneficiary, integrator fee bps, fee recipient, routes…
  if (d.length < 11) fail('the swap call is too short')
  if (d[0] !== from.contract || d[1]! + (d[2]! << 128n) !== amountIn) fail('the swap sells something else')
  if (d[3] !== to.contract) fail('the swap buys something else')
  if (d[6]! + (d[7]! << 128n) < toUnits(a.minOut, to.decimals)) fail('the swap may return less than the minimum you saw')
  if (d[8] !== account) fail('the swap pays someone else')
  if (d[9] !== 0n) fail('the swap takes an extra fee')
  return swapFee
}
