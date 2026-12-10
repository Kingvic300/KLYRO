/**
 * Sign-in challenges, separated from every transaction challenge.
 *
 * A passkey assertion carries only a 32-byte challenge. If a client signed a random value the server
 * chose, a compromised server could hand it a transaction's payload hash as a "sign-in" challenge and
 * get that transaction authorized. So the client never signs the server's value directly: it signs
 *
 *   sha256("KLYRO_LOGIN_V1" || nonce)
 *
 * which no transaction payload can equal without a SHA-256 preimage. The prefixes Klyro signs over
 * differ by their 7th byte (KLYRO_L…, KLYRO_J…, KLYRO_M…, KLYRO_V1…), and Soroban, Sui and Starknet
 * payloads are hashes of other preimages, so no two domains can produce the same challenge.
 */
import { sha256 } from '@noble/hashes/sha2.js'

export const LOGIN_DOMAIN = 'KLYRO_LOGIN_V1'

/** The challenge a passkey signs to sign in, from the server's nonce. */
export function loginChallenge(nonce: Uint8Array): Uint8Array {
  if (nonce.length !== 32) throw new Error('a sign-in nonce is 32 bytes')
  const prefix = new TextEncoder().encode(LOGIN_DOMAIN)
  const msg = new Uint8Array(prefix.length + nonce.length)
  msg.set(prefix)
  msg.set(nonce, prefix.length)
  return sha256(msg)
}
