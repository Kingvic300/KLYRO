/**
 * Klyro on Starknet: the hashes and addresses the Cairo contracts compute (contracts/starknet),
 * reproduced off-chain. Pure functions only; the network calls are in src/service/starknet.
 */
import { p256 } from '@noble/curves/nist.js'
import { hash, shortString } from 'starknet'

export interface SnCall {
  to: string
  selector: string
  calldata: string[]
}

const poseidon = (xs: (string | bigint)[]) => BigInt(hash.computePoseidonHashOnElements(xs.map((x) => BigInt(x))))
export const selector = (name: string) => hash.getSelectorFromName(name)
export const DOMAIN = shortString.encodeShortString('KLYRO_SN_V1')
export const SESSION_DOMAIN = shortString.encodeShortString('KLYRO_SN_SESSION')
const MASK_128 = (1n << 128n) - 1n

export function hashCalls(calls: SnCall[]) {
  return poseidon(calls.map((c) => poseidon([c.to, c.selector, poseidon(c.calldata)])))
}

/** KlyroAccount::signing_hash: what the passkey signs for `calls`. */
export function signingHash(chainId: string, account: string, nonce: bigint, expiresAt: bigint, calls: SnCall[]) {
  return poseidon([DOMAIN, chainId, account, nonce, expiresAt, hashCalls(calls)])
}

/** KlyroAccount::session_hash: what a session key signs for one transfer of its token. */
export function sessionHash(chainId: string, account: string, key: string, sessionNonce: bigint, token: string, recipient: string, amount: bigint, expiresAt: bigint) {
  return poseidon([SESSION_DOMAIN, chainId, account, key, sessionNonce, token, recipient, amount & MASK_128, amount >> 128n, expiresAt])
}

/** A felt as the 32 big-endian bytes the passkey signs as its challenge. */
export const challengeBytes = (h: bigint) => Uint8Array.from(Buffer.from(h.toString(16).padStart(64, '0'), 'hex'))

export const u256 = (v: bigint) => [(v & MASK_128).toString(), (v >> 128n).toString()]

/** A P-256 key (33 or 65 bytes SEC1) as the contract's (x, y). */
export function point(key: Uint8Array) {
  const p = p256.Point.fromHex(Buffer.from(key).toString('hex'))
  return { x: p.x, y: p.y }
}

/** A 32-byte value (rpIdHash) as a u256. */
export const bytesToBig = (b: Uint8Array) => BigInt('0x' + Buffer.from(b).toString('hex'))

/** KlyroFactory::salt. */
export function salt(x: bigint, y: bigint, rpIdHash: bigint) {
  return poseidon([x & MASK_128, x >> 128n, y & MASK_128, y >> 128n, rpIdHash & MASK_128, rpIdHash >> 128n])
}

/** The account constructor's calldata: (pk_x, pk_y, rp_id_hash) as u256s. */
export const constructorCalldata = (x: bigint, y: bigint, rpIdHash: bigint) => [...u256(x), ...u256(y), ...u256(rpIdHash)]

/** The address the factory deploys this passkey's account at (deployer = the factory). */
export function accountAddress(factory: string, accountClass: string, x: bigint, y: bigint, rpIdHash: bigint) {
  return normalize(hash.calculateContractAddressFromHash(salt(x, y, rpIdHash).toString(), accountClass, constructorCalldata(x, y, rpIdHash), factory))
}

/** 0x + 64 lowercase hex: one spelling per address, so they compare and store as equal. */
export const normalize = (a: string | bigint) => '0x' + BigInt(a).toString(16).padStart(64, '0')

/** A Starknet address: 0x and 1-64 hex digits, below 2^251. */
export const isStarknetAddress = (s: string) => /^0x[0-9a-fA-F]{1,64}$/.test(s) && BigInt(s) > 0n && BigInt(s) < 2n ** 251n

/** WebAuthnSignature as the contract's calldata (x, y, authenticator_data, client_data_json, r, s). */
export function webauthnCalldata(x: bigint, y: bigint, authenticatorData: Uint8Array, clientDataJSON: Uint8Array, compact: Uint8Array) {
  const r = bytesToBig(compact.slice(0, 32))
  const s = bytesToBig(compact.slice(32, 64))
  return [...u256(x), ...u256(y), ...byteArray(authenticatorData), ...byteArray(clientDataJSON), ...u256(r), ...u256(s)]
}

/** Cairo ByteArray serialization: full 31-byte words, then the pending word and its length. */
export function byteArray(b: Uint8Array) {
  const words: string[] = []
  let i = 0
  for (; i + 31 <= b.length; i += 31) words.push(bytesToBig(b.slice(i, i + 31)).toString())
  const rest = b.slice(i)
  return [String(words.length), ...words, rest.length ? bytesToBig(rest).toString() : '0', String(rest.length)]
}

/** Calls as `Array<Call>` calldata: len, then (to, selector, calldata_len, ...calldata) each. */
export function callsCalldata(calls: SnCall[]) {
  return [String(calls.length), ...calls.flatMap((c) => [c.to, c.selector, String(c.calldata.length), ...c.calldata])]
}
