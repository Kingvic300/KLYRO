/**
 * VirtualPasskey: a genuine P-256 credential producing WebAuthn-shaped assertions
 * (authenticatorData, clientDataJSON in Chrome's serialization, DER signature).
 * A cryptographic test fixture, NOT a browser or hardware authenticator.
 */
import { randomBytes } from 'node:crypto'
import { p256 } from '@noble/curves/nist.js'
import { b64url, sha256 } from '../src/utils/encoding'

export const ORIGIN = 'http://localhost:5180'
export const RP_ID = 'localhost'

export class VirtualPasskey {
  readonly secret = p256.utils.randomSecretKey()
  readonly publicKey = p256.getPublicKey(this.secret, true)
  readonly credentialId = b64url(new Uint8Array(randomBytes(16)))
  counter: number
  constructor(
    readonly opts: { kind?: 'webauthn' | 'browser'; counter?: 'zero' | 'increment'; rpId?: string; origin?: string } = {},
  ) {
    this.counter = 0
  }
  get kind() {
    return this.opts.kind ?? 'webauthn'
  }
  /** Signs a WebAuthn assertion over `challenge`. Overrides let tests forge bad ones. */
  assert(challenge: Uint8Array, o: { flags?: number; origin?: string; rpId?: string; type?: string; counter?: number; crossOrigin?: boolean; raw?: boolean; signWith?: Uint8Array; tamper?: boolean } = {}) {
    if (this.opts.counter === 'increment') this.counter++
    const count = o.counter ?? (this.opts.counter === 'increment' ? this.counter : 0)
    const ctr = new Uint8Array(4)
    new DataView(ctr.buffer).setUint32(0, count)
    const authenticatorData = new Uint8Array([...sha256(o.rpId ?? this.opts.rpId ?? RP_ID), o.flags ?? 0x05, ...ctr])
    const cd = JSON.stringify({ type: o.type ?? 'webauthn.get', challenge: b64url(challenge), origin: o.origin ?? this.opts.origin ?? ORIGIN, crossOrigin: o.crossOrigin ?? false })
    const clientDataJSON = new TextEncoder().encode(cd)
    const signed = new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)])
    const sig = p256.sign(signed, o.signWith ?? this.secret, { prehash: true, lowS: false, format: o.raw ? 'compact' : 'der' })
    if (o.tamper) sig[sig.length - 3] ^= 1
    return { credentialId: this.credentialId, authenticatorData: b64url(authenticatorData), clientDataJSON: b64url(clientDataJSON), signature: b64url(sig) }
  }
}

