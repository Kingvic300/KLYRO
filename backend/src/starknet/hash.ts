/** The Klyro Starknet signing hash, matching KlyroAccount::signing_hash in contracts/starknet. */
import { hash, shortString } from 'starknet'

export interface SnCall {
  to: string
  selector: string
  calldata: string[]
}

const poseidon = (xs: (string | bigint)[]) => BigInt(hash.computePoseidonHashOnElements(xs.map((x) => BigInt(x))))
export const selector = (name: string) => hash.getSelectorFromName(name)
export const DOMAIN = shortString.encodeShortString('KLYRO_SN_V1')

export function hashCalls(calls: SnCall[]) {
  return poseidon(calls.map((c) => poseidon([c.to, c.selector, poseidon(c.calldata)])))
}

export function signingHash(chainId: string, account: string, nonce: bigint, expiresAt: bigint, calls: SnCall[]) {
  return poseidon([DOMAIN, chainId, account, nonce, expiresAt, hashCalls(calls)])
}

/** A felt as the 32 big-endian bytes the passkey signs as its challenge. */
export const challengeBytes = (h: bigint) => Uint8Array.from(Buffer.from(h.toString(16).padStart(64, '0'), 'hex'))

export const u256 = (v: bigint) => [(v & ((1n << 128n) - 1n)).toString(), (v >> 128n).toString()]
