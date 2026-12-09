/**
 * One passkey confirmation for every account of a Klyro wallet (Stellar, Starknet, and any chain added
 * later). The WebAuthn challenge is sha256("KLYRO_JOINT_V1" || h[0] || ... || h[n-1]): one 32-byte
 * signing hash per account, each computed by that account's own rules, in a fixed order. Each account
 * contract is given the whole list and its own index, checks that its hash is there, and recomputes the
 * challenge. contracts/stellar (JointSignature) and contracts/starknet (execute_joint) do the same.
 *
 * Adding a chain: compute its account's signing hash as 32 bytes, add it to the list, and teach its
 * contract the same check. The other contracts need no change.
 */
import { createHash } from 'node:crypto'

export const JOINT_DOMAIN = 'KLYRO_JOINT_V1'
export const MAX_JOINT = 8

/** The order of accounts in a joint challenge. A new chain goes at the end. */
export const JOINT_ORDER = ['stellar', 'starknet'] as const
export type JointChain = (typeof JOINT_ORDER)[number]

export function jointChallenge(hashes: Uint8Array[]): Uint8Array {
  if (hashes.length < 2 || hashes.length > MAX_JOINT) throw new Error('a joint challenge covers 2 to 8 accounts')
  const h = createHash('sha256').update(JOINT_DOMAIN)
  for (const x of hashes) {
    if (x.length !== 32) throw new Error('each account hash is 32 bytes')
    h.update(x)
  }
  return new Uint8Array(h.digest())
}

/** A field element (or any value below 2^256) as 32 bytes, big-endian. */
export function be32(v: bigint): Uint8Array {
  return Uint8Array.from(Buffer.from(v.toString(16).padStart(64, '0'), 'hex'))
}
