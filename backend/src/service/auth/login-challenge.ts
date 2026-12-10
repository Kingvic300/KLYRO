/**
 * Sign-in challenges, separated from every transaction challenge (docs/MULTICHAIN_PLAN.md, T-1).
 *
 * The server sends a random 32-byte nonce; the passkey signs sha256("KLYRO_LOGIN_V1" || nonce). A
 * client that computes this itself can never be tricked into signing a transaction payload as a
 * sign-in, because no payload equals that hash without a SHA-256 preimage. Responses still carry the
 * derived `challenge` so clients built before this change keep working; @klyro/sdk/login computes it
 * on the device. Keep the two implementations identical (test/stellar/client-verify.test.ts).
 */
import { createHash } from 'node:crypto'

export const LOGIN_DOMAIN = 'KLYRO_LOGIN_V1'

export function loginChallenge(nonce: Uint8Array): Uint8Array {
  if (nonce.length !== 32) throw new Error('a sign-in nonce is 32 bytes')
  return new Uint8Array(createHash('sha256').update(LOGIN_DOMAIN).update(nonce).digest())
}
