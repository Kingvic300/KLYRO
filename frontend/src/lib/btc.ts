/**
 * Bitcoin in the wallet. Klyro holds no Bitcoin key: the key is derived on this phone from the passkey's PRF
 * secret (WebAuthn `prf` extension) every time it is needed, and is never stored or sent anywhere. Only the
 * address (bc1q…, native SegWit) is registered with Klyro, so purchases can be delivered to it.
 *
 * The same passkey always gives the same key, so the wallet can be rebuilt from the passkey alone. A passkey
 * that cannot do PRF cannot make this wallet: it is refused, never replaced with something weaker.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { ripemd160 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bech32 } from '@scure/base'
import type { PasskeyRecord } from './passkey'

const enc = new TextEncoder()
/** Fixed forever: changing it changes every wallet's key. */
const PRF_SALT = enc.encode('klyro/bitcoin/v1/prf-salt')
const KEY_INFO = enc.encode("klyro/bitcoin/v1/m/84'/0'/0'/0/0")

/** The native-SegWit mainnet address of a private key. */
export function btcAddressOf(priv: Uint8Array): string {
  const h = ripemd160(sha256(secp256k1.getPublicKey(priv, true)))
  return bech32.encode('bc', [0, ...bech32.toWords(h)])
}

/** A valid secp256k1 key from the PRF secret: HKDF, and the (astronomically unlikely) out-of-range output hashed again. */
export function btcKeyFromPrf(prf: Uint8Array): Uint8Array {
  let k = hkdf(sha256, prf, enc.encode('klyro/bitcoin/v1/salt'), KEY_INFO, 32)
  for (let i = 0; i < 8 && !secp256k1.utils.isValidSecretKey(k); i++) k = sha256(k)
  if (!secp256k1.utils.isValidSecretKey(k)) throw new Error('Could not make a Bitcoin key.')
  return k
}

/* ------------------------------------------------------------ device policy */

export type BtcDevice = { ok: true } | { ok: false; reason: string; fix: string }

/**
 * Whether this device may make the Bitcoin wallet. By what the device is, never by brand or OS version:
 * any phone or tablet (iPhone, any Android maker, HarmonyOS) passes this check, and every desktop-class
 * computer (Mac, Windows, Linux, ChromeOS) fails it. A desktop would otherwise get the key when a phone
 * answered over the QR code, so desktops are refused no matter how they reach the passkey.
 */
export function btcDevice(): BtcDevice {
  const nav = globalThis.navigator as (Navigator & { userAgentData?: { mobile?: boolean } }) | undefined
  if (!nav || !('credentials' in nav) || typeof PublicKeyCredential === 'undefined') {
    return { ok: false, reason: 'This browser cannot use fingerprint or face sign-in.', fix: 'Open Klyro in Safari on iPhone or Chrome on Android.' }
  }
  const ua = nav.userAgent ?? ''
  const touch = (nav.maxTouchPoints ?? 0) > 1
  const mobile =
    !!nav.userAgentData?.mobile ||
    /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(ua) ||
    (/Macintosh/.test(ua) && touch) // iPadOS reports a Mac; its touch screen gives it away
  const desktopClass = /CrOS/.test(ua) || (!mobile && /Windows NT|Macintosh|X11|Linux/.test(ua))
  if (!mobile || desktopClass) {
    return { ok: false, reason: 'The Bitcoin wallet can only be made on a phone or tablet.', fix: 'Open Klyro on your phone and make it there.' }
  }
  return { ok: true }
}

/* ---------------------------------------------------------------- PRF */

export class PrfUnsupported extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PrfUnsupported'
  }
}

const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

/** One passkey prompt: the PRF secret for this passkey, or PrfUnsupported when this phone's passkey provider gives none. */
export async function prfSecret(passkey: PasskeyRecord, salt = PRF_SALT, coin = 'Bitcoin', elsewhere = false): Promise<Uint8Array> {
  if (passkey.kind !== 'webauthn') throw new PrfUnsupported(`This wallet is protected by a PIN in the browser, which cannot hold a ${coin} key.`)
  const options: PublicKeyCredentialRequestOptions & { hints?: string[] } = {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId: location.hostname,
    allowCredentials: [{ type: 'public-key', id: fromB64url(passkey.credentialId) }],
    userVerification: 'required',
    // `elsewhere`: the passkey may be on another phone or a security key, so the browser is left to ask where.
    ...(elsewhere ? {} : { hints: ['client-device'] }),
    timeout: 120_000,
    extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
  }
  const cred = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null
  if (!cred) throw new Error('Cancelled.')
  const out = (cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first
  if (!out || out.byteLength !== 32) {
    throw new PrfUnsupported(`This phone's fingerprint or face sign-in provider does not support the secret a ${coin} wallet needs. Nothing was created.`)
  }
  return new Uint8Array(out)
}

/**
 * The Bitcoin key of this passkey. Used to make the wallet and, later, to sign. The caller must drop it as soon as
 * it is done. Wipe `key` after use: `key.fill(0)`.
 */
export async function btcKey(passkey: PasskeyRecord): Promise<Uint8Array> {
  const device = btcDevice()
  if (!device.ok) throw new PrfUnsupported(`${device.reason} ${device.fix}`)
  const prf = await prfSecret(passkey)
  try {
    return btcKeyFromPrf(prf)
  } finally {
    prf.fill(0)
  }
}

/**
 * Makes the wallet's address, proving first that this passkey gives the same secret twice. A provider that
 * returns a different value each time would give an address nobody could get back to, and the Bitcoin sent to
 * it would be lost: so two prompts, once, and both must agree.
 */
export async function createBtcAddress(passkey: PasskeyRecord): Promise<string> {
  const a = await btcKey(passkey)
  const b = await btcKey(passkey)
  try {
    const x = btcAddressOf(a)
    if (x !== btcAddressOf(b)) throw new PrfUnsupported("This phone's fingerprint or face sign-in gives a different secret each time, so a Bitcoin wallet cannot be made safely. Nothing was created.")
    return x
  } finally {
    a.fill(0)
    b.fill(0)
  }
}

