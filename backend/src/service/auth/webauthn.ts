/**
 * Server-side WebAuthn assertion verification (P-256 / ES256 only), using @noble/curves
 * for the signature. Checks: ceremony type, challenge, exact origin, crossOrigin, rpIdHash,
 * UP and UV flags, signature counter, and the signature against the registered key.
 *
 * Browser-key signers (a P-256 key in WebCrypto wrapped by a PIN) produce the same shape,
 * but their "UP/UV" flags are set by app code, not by an authenticator: they prove only
 * possession of the key, not user presence or hardware protection.
 */
import { p256 } from '@noble/curves/nist.js'
import { b64url, decodeB64, safeEqual, sha256 } from '../../utils/encoding'

export interface AssertionInput {
  credentialId: string
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  /** DER (as navigator.credentials returns) or 64-byte r‖s. */
  signature: Uint8Array
}

export interface VerifyParams {
  publicKey: Uint8Array
  challenge: Uint8Array
  origins: string[]
  rpId: string
  storedSignCount: number
  /**
   * Also require the exact serialization the on-chain program matches
   * ("type":"webauthn.get" and "challenge":"…" with no whitespace).
   */
  onchainShape?: boolean
}

export type VerifyResult =
  | { ok: true; signCount: number; compactSignature: Uint8Array; flags: number }
  | { ok: false; reason: string }

const fail = (reason: string): VerifyResult => ({ ok: false, reason })

/**
 * The accepted relying-party id this assertion was made for (its rpIdHash), or the first
 * (current) one when none matches, which then fails verification as rp_id_mismatch.
 */
export function matchRpId(authenticatorData: Uint8Array, rpIds: string[]): string {
  const h = authenticatorData.slice(0, 32)
  return rpIds.find((r) => h.length === 32 && safeEqual(h, sha256(r))) ?? rpIds[0]!
}

/** Low-S compact (r‖s) form, as the secp256r1 precompile requires. */
export function normalizeSignature(sig: Uint8Array): Uint8Array | null {
  try {
    const s = sig.length === 64 ? p256.Signature.fromBytes(sig, 'compact') : p256.Signature.fromBytes(sig, 'der')
    const low = s.hasHighS() ? new p256.Signature(s.r, p256.Point.Fn.ORDER - s.s) : s
    return low.toBytes('compact')
  } catch {
    return null
  }
}

export function verifyAssertion(a: AssertionInput, p: VerifyParams): VerifyResult {
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown; topOrigin?: unknown }
  try {
    client = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(a.clientDataJSON))
  } catch {
    return fail('client_data_unparseable')
  }
  if (client.type !== 'webauthn.get') return fail('wrong_ceremony_type')
  let challenge: Uint8Array
  try {
    challenge = decodeB64(String(client.challenge ?? ''))
  } catch {
    return fail('challenge_mismatch')
  }
  if (!safeEqual(challenge, p.challenge)) return fail('challenge_mismatch')
  if (typeof client.origin !== 'string' || !p.origins.includes(client.origin)) return fail('origin_not_allowed')
  if (client.crossOrigin === true || client.topOrigin !== undefined) return fail('cross_origin')
  if (p.onchainShape) {
    const raw = new TextDecoder().decode(a.clientDataJSON)
    if (!raw.includes('"type":"webauthn.get"') || !raw.includes(`"challenge":"${b64url(p.challenge)}"`)) return fail('client_data_shape')
  }

  const ad = a.authenticatorData
  if (ad.length < 37) return fail('authenticator_data_short')
  if (!safeEqual(ad.slice(0, 32), sha256(p.rpId))) return fail('rp_id_mismatch')
  const flags = ad[32]
  if (!(flags & 0x01)) return fail('user_not_present')
  if (!(flags & 0x04)) return fail('user_not_verified')

  const compact = normalizeSignature(a.signature)
  if (!compact) return fail('signature_malformed')
  const signed = new Uint8Array([...ad, ...sha256(a.clientDataJSON)])
  let ok = false
  try {
    ok = p256.verify(compact, signed, p.publicKey, { prehash: true, lowS: true, format: 'compact' })
  } catch {
    ok = false
  }
  if (!ok) return fail('bad_signature')

  // Counter: synced passkeys report 0 forever; that is allowed. If either side is non-zero the
  // counter must strictly increase, otherwise the credential may have been cloned.
  const signCount = new DataView(ad.buffer, ad.byteOffset).getUint32(33)
  if ((signCount !== 0 || p.storedSignCount !== 0) && signCount <= p.storedSignCount) return fail('counter_regression')
  return { ok: true, signCount, compactSignature: compact, flags }
}

/** True when the request comes from a page on one of the legacy rpIds (rpIds[0] is the current one). */
export function isLegacyOrigin(origin: string | undefined, rpIds: string[]): boolean {
  if (!origin) return false
  let host: string
  try {
    host = new URL(origin).hostname
  } catch {
    return false
  }
  return rpIds.slice(1).some((r) => host === r || host.endsWith(`.${r}`))
}
