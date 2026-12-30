import { p256 } from '@noble/curves/nist.js'
import { argonKey } from './argon'
import { concat, dec, enc, equal, fromB64, fromB64url, sha256, toB64, toB64url, u8 } from './bytes'

/**
 * Two kinds of signer produce the same WebAuthn-shaped assertion, so the
 * on-chain program verifies both the same way:
 *  - 'webauthn': a real passkey (platform, password manager, security key, phone)
 *  - 'browser':  a P-256 key made by WebCrypto in this browser, wrapped with a PIN.
 *                Fallback for machines with no authenticator and no Bluetooth.
 */
export type SignerKind = 'webauthn' | 'browser'

export interface PasskeyRecord {
  kind?: SignerKind
  credentialId: string // base64url
  publicKeySpki: string // base64
  publicKey: string // base64, 33-byte compressed P-256 point
  rpId: string
  label: string
  createdAt: number
  signCount: number
  wrapped?: { salt: string; iv: string; key: string; kdf?: 'pbkdf2' | 'argon2id' } // browser kind only
}

export interface Assertion {
  challenge: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  signatureDer: Uint8Array
  signatureRaw: Uint8Array // r || s, low-S
  credentialId: string
}

export interface Check {
  id: string
  label: string
  detail: string
  ok: boolean
}

export const passkeysSupported = () =>
  typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials

export const browserKeysSupported = () => typeof crypto !== 'undefined' && !!crypto.subtle

export async function platformAuthenticatorAvailable() {
  if (!passkeysSupported()) return false
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch {
    return false
  }
}

export interface Capabilities {
  webauthn: boolean
  platform: boolean // Touch ID, Windows Hello, Android, Google/iCloud passkeys
  hybrid: boolean | null // phone-as-authenticator; needs Bluetooth
  browserKey: boolean
}

export async function capabilities(): Promise<Capabilities> {
  const webauthn = passkeysSupported()
  let platform = await platformAuthenticatorAvailable()
  let hybrid: boolean | null = null
  type CapsFn = () => Promise<Record<string, boolean>>
  const getCaps = webauthn ? (PublicKeyCredential as unknown as { getClientCapabilities?: CapsFn }).getClientCapabilities : undefined
  if (getCaps) {
    try {
      const c = await getCaps.call(PublicKeyCredential)
      platform = platform || !!c.passkeyPlatformAuthenticator || !!c.userVerifyingPlatformAuthenticator
      hybrid = c.hybridTransport ?? null
    } catch {
      /* older browsers */
    }
  }
  return { webauthn, platform, hybrid, browserKey: browserKeysSupported() }
}

const rpId = () => location.hostname

/** True on a phone or tablet: it uses its own passkey. Every other device scans a QR code with a phone. */
export function isPhone(): boolean {
  const nav = (globalThis as { navigator?: Navigator & { userAgentData?: { mobile?: boolean } } }).navigator
  if (!nav) return false
  if (nav.userAgentData?.mobile) return true
  const ua = nav.userAgent ?? ''
  // iPadOS reports a Mac user agent; touch gives it away.
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1)
}
/** Phones use their own passkey; other devices are pointed at the phone QR flow. */
const hints = () => (isPhone() ? ['client-device'] : ['hybrid'])

function compress(uncompressed: Uint8Array) {
  // 0x04 || X(32) || Y(32)  ->  (0x02 | Y parity) || X
  const x = uncompressed.slice(1, 33)
  const yOdd = uncompressed[64] & 1
  return concat(Uint8Array.of(yOdd ? 0x03 : 0x02), x)
}

/* ---------------------------------------------------------------- CBOR */

/** Minimal CBOR reader: enough for attestationObject and a COSE EC2 key. */
function cbor(bytes: Uint8Array) {
  let o = 0
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  function len(info: number): number {
    if (info < 24) return info
    if (info === 24) return bytes[o++]
    if (info === 25) return (o += 2), view.getUint16(o - 2)
    if (info === 26) return (o += 4), view.getUint32(o - 4)
    throw new Error('Unsupported CBOR length')
  }
  function item(): unknown {
    const b = bytes[o++]
    const major = b >> 5
    const info = b & 31
    switch (major) {
      case 0:
        return len(info)
      case 1:
        return -1 - len(info)
      case 2: {
        const n = len(info)
        return bytes.slice(o, (o += n))
      }
      case 3: {
        const n = len(info)
        return dec.decode(bytes.slice(o, (o += n)))
      }
      case 4: {
        const n = len(info)
        return Array.from({ length: n }, item)
      }
      case 5: {
        const n = len(info)
        const m = new Map<unknown, unknown>()
        for (let i = 0; i < n; i++) m.set(item(), item())
        return m
      }
      case 7:
        if (info === 20) return false
        if (info === 21) return true
        if (info === 22) return null
        throw new Error('Unsupported CBOR simple value')
      default:
        throw new Error('Unsupported CBOR type')
    }
  }
  return { item, offset: () => o }
}

/** Pull the uncompressed P-256 point from attestationObject (Firefox / older browsers). */
function pointFromAttestation(attObj: Uint8Array): Uint8Array {
  const top = cbor(attObj).item() as Map<string, unknown>
  const authData = top.get('authData') as Uint8Array
  const flags = authData[32]
  if (!(flags & 0x40)) throw new Error('Authenticator returned no credential data.')
  let o = 37 + 16 // rpIdHash, flags, signCount, aaguid
  const idLen = (authData[o] << 8) | authData[o + 1]
  o += 2 + idLen
  const key = cbor(authData.slice(o)).item() as Map<number, unknown>
  if (key.get(3) !== -7) throw new Error('Authenticator did not return a P-256 key.')
  return concat(Uint8Array.of(4), key.get(-2) as Uint8Array, key.get(-3) as Uint8Array)
}

function spkiFromPoint(point: Uint8Array) {
  // DER prefix for an id-ecPublicKey / prime256v1 SubjectPublicKeyInfo
  const prefix = Uint8Array.from([0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00])
  return concat(prefix, point)
}

/* ---------------------------------------------------------------- WebAuthn */

/**
 * `backup`: a second passkey, kept anywhere the person likes (another phone, a security key, another password manager) but not
 * where one of `not` already is. It is also asked for the secret that Bitcoin and Gno copies are locked with.
 */
export async function createPasskey(label: string, backup?: { not: string[] }, ask?: PrfAsk): Promise<PasskeyRecord> {
  if (!passkeysSupported()) throw new Error('This browser does not support fingerprint or face sign-in.')
  const options: PublicKeyCredentialCreationOptions & { hints?: string[] } = {
    rp: { name: 'Klyro', id: rpId() },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: label, displayName: label },
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }], // ES256 / P-256 only
    authenticatorSelection: { ...(backup ? {} : { authenticatorAttachment: isPhone() ? ('platform' as const) : ('cross-platform' as const) }), residentKey: 'preferred', requireResidentKey: false, userVerification: 'required' },
    // Always make the passkey on a phone: on the phone itself, or by scanning a QR code from any other device.
    ...(backup ? { excludeCredentials: backup.not.map((id) => ({ type: 'public-key' as const, id: new Uint8Array(fromB64url(id)) })) } : { hints: hints() }),
    attestation: 'none',
    timeout: 120_000,
    extensions: { credProps: true, ...(backup ? { prf: {} } : prfExtension(ask).extensions) } as AuthenticationExtensionsClientInputs,
  }
  const cred = (await navigator.credentials.create({ publicKey: options })) as PublicKeyCredential | null
  if (!cred) throw new Error('Fingerprint or face setup was cancelled.')
  const resp = cred.response as AuthenticatorAttestationResponse
  // Off a phone, only accept a passkey made on a phone over the QR flow. A password manager
  // (Chrome's own or an extension) can answer instead and ignore the request, so check what came back.
  if (!isPhone() && !backup) {
    const transports = typeof resp.getTransports === 'function' ? resp.getTransports() : null
    const attachment = (cred as PublicKeyCredential & { authenticatorAttachment?: string | null }).authenticatorAttachment
    if (attachment === 'platform' || (transports && !transports.includes('hybrid'))) {
      const err = new Error('The fingerprint or face sign-in was saved in a password manager, not on your phone.')
      err.name = 'NotOnPhone'
      throw err
    }
  }

  let raw: Uint8Array
  const spkiBuf = typeof resp.getPublicKey === 'function' ? resp.getPublicKey() : null
  if (spkiBuf) {
    const spki = u8(spkiBuf)
    raw = spki.slice(spki.length - 65)
  } else {
    raw = pointFromAttestation(u8(resp.attestationObject))
  }
  if (raw[0] !== 0x04 || raw.length !== 65) throw new Error('Unexpected public key encoding.')
  givePrf(cred, ask)
  return {
    kind: 'webauthn',
    credentialId: toB64url(u8(cred.rawId)),
    publicKeySpki: toB64(spkiFromPoint(raw)),
    publicKey: toB64(compress(raw)),
    rpId: rpId(),
    label,
    createdAt: Date.now(),
    signCount: 0,
  }
}

/** Two secrets to bring back with a signature (WebAuthn `prf`). `got` is called only when the passkey gives both; it must wipe them. */
export interface PrfAsk {
  salts: [Uint8Array, Uint8Array]
  got: (first: Uint8Array, second: Uint8Array) => void
}
const prfExtension = (ask?: PrfAsk) => (ask ? { extensions: { prf: { eval: { first: ask.salts[0], second: ask.salts[1] } } } as AuthenticationExtensionsClientInputs } : {})
/** Handed over apart from the assertion, which goes to the server: a secret must never travel with it. */
function givePrf(cred: PublicKeyCredential, ask?: PrfAsk) {
  if (!ask) return
  const r = (cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer; second?: ArrayBuffer } } }).prf?.results
  if (r?.first?.byteLength === 32 && r.second?.byteLength === 32) ask.got(new Uint8Array(r.first), new Uint8Array(r.second))
}

/** Discoverable sign-in over a server challenge: the user picks a passkey, we get a full assertion. */
export async function discoverAssertion(challenge: Uint8Array, ask?: PrfAsk) {
  const options: PublicKeyCredentialRequestOptions & { hints?: string[] } = {
    challenge: new Uint8Array(challenge),
    rpId: rpId(),
    userVerification: 'required',
    hints: hints(),
    timeout: 120_000,
    ...prfExtension(ask),
  }
  const cred = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null
  if (!cred) throw new Error('Sign-in was cancelled.')
  givePrf(cred, ask)
  const r = cred.response as AuthenticatorAssertionResponse
  return {
    credentialId: toB64url(u8(cred.rawId)),
    authenticatorData: toB64url(u8(r.authenticatorData)),
    clientDataJSON: toB64url(u8(r.clientDataJSON)),
    signature: toB64url(u8(r.signature)),
  }
}

/** Discoverable sign-in: returns the credential id the user picked. */
export async function discoverPasskey(): Promise<string> {
  const options: PublicKeyCredentialRequestOptions & { hints?: string[] } = {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId: rpId(),
    userVerification: 'required',
    hints: hints(),
    timeout: 120_000,
  }
  const cred = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null
  if (!cred) throw new Error('Sign-in was cancelled.')
  return toB64url(u8(cred.rawId))
}

/* ---------------------------------------------------------------- Browser key */

const PBKDF2_ROUNDS = 310_000
export const MIN_PIN = 4

/** Argon2id is memory-hard, so every guess at a copied key's PIN costs 64 MiB. */
async function pinKey(pin: string, salt: Uint8Array, kdf: 'pbkdf2' | 'argon2id' = 'argon2id') {
  if (kdf === 'argon2id') {
    const bytes = await argonKey(pin, salt)
    const key = await crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'AES-GCM' }, false, ['wrapKey', 'unwrapKey'])
    bytes.fill(0)
    return key
  }
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: new Uint8Array(salt), iterations: PBKDF2_ROUNDS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  )
}

export async function createBrowserKey(label: string, pin: string): Promise<PasskeyRecord> {
  if (!browserKeysSupported()) throw new Error('This browser has no WebCrypto support.')
  if (!new RegExp(`^\\d{${MIN_PIN}}$`).test(pin)) throw new Error(`Use a ${MIN_PIN}-digit PIN.`)
  if (/^(\d)\1+$/.test(pin) || '0123456789012345678'.includes(pin) || '9876543210987654321'.includes(pin))
    throw new Error('That PIN is too easy to guess. Avoid repeated or sequential digits.')
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const raw = u8(await crypto.subtle.exportKey('raw', pair.publicKey))
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const wrapped = u8(await crypto.subtle.wrapKey('pkcs8', pair.privateKey, await pinKey(pin, salt, 'argon2id'), { name: 'AES-GCM', iv }))
  return {
    kind: 'browser',
    credentialId: toB64url(crypto.getRandomValues(new Uint8Array(16))),
    publicKeySpki: toB64(spkiFromPoint(raw)),
    publicKey: toB64(compress(raw)),
    rpId: rpId(),
    label,
    createdAt: Date.now(),
    signCount: 0,
    wrapped: { salt: toB64(salt), iv: toB64(iv), key: toB64(wrapped), kdf: 'argon2id' },
  }
}

/* Wrong-PIN backoff. Stored in this browser, so it slows guessing at the screen;
 * the Argon2id cost and the on-chain spending caps are what protect a copied key. */
const FAILS = 'klyro.pinFails'
const FREE_TRIES = 5
function readFails(): { n: number; until: number } {
  try {
    return JSON.parse(localStorage.getItem(FAILS) ?? '') ?? { n: 0, until: 0 }
  } catch {
    return { n: 0, until: 0 }
  }
}
export function pinWaitSeconds() {
  return Math.max(0, Math.ceil((readFails().until - Date.now()) / 1000))
}
export function recordFail() {
  const f = readFails()
  const n = f.n + 1
  const wait = n < FREE_TRIES ? 0 : Math.min(3600, 30 * 2 ** (n - FREE_TRIES)) * 1000
  localStorage.setItem(FAILS, JSON.stringify({ n, until: Date.now() + wait }))
  return { left: Math.max(0, FREE_TRIES - n), wait: wait / 1000 }
}
export const clearFails = () => localStorage.removeItem(FAILS)

export async function unlockBrowserKey(rec: PasskeyRecord, pin: string) {
  const w = rec.wrapped
  if (!w) throw new Error('This signer has no stored key.')
  const waiting = pinWaitSeconds()
  if (waiting) {
    const e = new Error(`Too many wrong PINs. Try again in ${waiting < 60 ? `${waiting}s` : `${Math.ceil(waiting / 60)} min`}.`)
    e.name = 'PinLocked'
    throw e
  }
  try {
    return await crypto.subtle.unwrapKey(
      'pkcs8',
      new Uint8Array(fromB64(w.key)),
      await pinKey(pin, fromB64(w.salt), w.kdf ?? 'pbkdf2'),
      { name: 'AES-GCM', iv: new Uint8Array(fromB64(w.iv)) },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    ).then((k) => (clearFails(), k))
  } catch {
    const f = recordFail()
    const e = new Error(
      f.wait ? `Wrong PIN. Locked for ${f.wait < 60 ? `${f.wait}s` : `${Math.ceil(f.wait / 60)} min`}.` : `Wrong PIN. ${f.left} ${f.left === 1 ? 'try' : 'tries'} left before a wait.`,
    )
    e.name = 'WrongPin'
    throw e
  }
}

/** Builds the same authenticatorData / clientDataJSON a WebAuthn authenticator returns. */
async function signWithBrowserKey(rec: PasskeyRecord, challenge: Uint8Array, pin: string, unlocked?: CryptoKey): Promise<Assertion> {
  // A key the caller just unwrapped with this PIN skips a second (slow, memory-hard) derivation.
  const priv = unlocked ?? (await unlockBrowserKey(rec, pin))
  const count = rec.signCount + 1
  const counter = new Uint8Array(4)
  new DataView(counter.buffer).setUint32(0, count)
  // UP (0x01) | UV (0x04): the user was present and verified by PIN.
  const authenticatorData = concat(sha256(enc.encode(rec.rpId)), Uint8Array.of(0x05), counter)
  const clientDataJSON = enc.encode(
    JSON.stringify({ type: 'webauthn.get', challenge: toB64url(challenge), origin: location.origin, crossOrigin: false }),
  )
  const signed = concat(authenticatorData, sha256(clientDataJSON))
  const p1363 = u8(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, new Uint8Array(signed)))
  const sig = p256.Signature.fromBytes(p1363, 'compact')
  const low = sig.hasHighS() ? new p256.Signature(sig.r, p256.Point.Fn.ORDER - sig.s) : sig
  return {
    challenge,
    authenticatorData,
    clientDataJSON,
    signatureDer: low.toBytes('der'),
    signatureRaw: low.toBytes('compact'),
    credentialId: rec.credentialId,
  }
}

/* ---------------------------------------------------------------- Signing */

/** Sign `message`. The challenge is sha256(message). Browser keys need the PIN. */
export async function signWithPasskey(rec: PasskeyRecord, message: Uint8Array, pin?: string): Promise<Assertion> {
  return signChallenge(rec, sha256(message), pin)
}

/** Sign a raw challenge (a server sign-in challenge). Browser keys need the PIN, or the key unlockBrowserKey returned for it. */
export async function signChallenge(rec: PasskeyRecord, challenge: Uint8Array, pin?: string, unlocked?: CryptoKey, ask?: PrfAsk): Promise<Assertion> {
  if (rec.kind === 'browser') return signWithBrowserKey(rec, challenge, pin ?? '', unlocked)

  const options: PublicKeyCredentialRequestOptions & { hints?: string[] } = {
    challenge: new Uint8Array(challenge),
    rpId: rec.rpId,
    allowCredentials: [{ type: 'public-key', id: new Uint8Array(fromB64url(rec.credentialId)) }],
    userVerification: 'required',
    hints: hints(),
    timeout: 120_000,
    ...prfExtension(ask),
  }
  const cred = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null
  if (!cred) throw new Error('Approval was cancelled.')
  givePrf(cred, ask)
  const r = cred.response as AuthenticatorAssertionResponse
  const der = u8(r.signature)
  const sig = p256.Signature.fromBytes(der, 'der')
  const low = sig.hasHighS() ? new p256.Signature(sig.r, p256.Point.Fn.ORDER - sig.s) : sig
  return {
    challenge,
    authenticatorData: u8(r.authenticatorData),
    clientDataJSON: u8(r.clientDataJSON),
    signatureDer: der,
    signatureRaw: low.toBytes('compact'),
    credentialId: toB64url(u8(cred.rawId)),
  }
}

/**
 * Mirrors the checks the on-chain program has to run against the
 * secp256r1 verify instruction. A successful precompile alone is not enough.
 */
export async function verifyAssertion(rec: PasskeyRecord, a: Assertion): Promise<Check[]> {
  const checks: Check[] = []
  let client: { type?: string; challenge?: string; origin?: string; crossOrigin?: boolean } = {}
  try {
    client = JSON.parse(dec.decode(a.clientDataJSON))
  } catch {
    /* handled by checks below */
  }

  checks.push({ id: 'type', label: 'Ceremony type', detail: `clientDataJSON.type = ${client.type ?? '—'}`, ok: client.type === 'webauthn.get' })

  let challengeOk = false
  try {
    challengeOk = !!client.challenge && equal(fromB64url(client.challenge), a.challenge)
  } catch {
    challengeOk = false
  }
  checks.push({ id: 'challenge', label: 'Challenge binds message', detail: 'clientDataJSON.challenge == sha256(transaction message)', ok: challengeOk })

  checks.push({ id: 'origin', label: 'Origin', detail: client.origin ?? '—', ok: client.origin === location.origin && client.crossOrigin !== true })

  const rpIdHash = a.authenticatorData.slice(0, 32)
  checks.push({ id: 'rp', label: 'Relying party', detail: `rpIdHash == sha256("${rec.rpId}")`, ok: equal(rpIdHash, sha256(enc.encode(rec.rpId))) })

  const flags = a.authenticatorData[32] ?? 0
  const up = !!(flags & 0x01)
  const uv = !!(flags & 0x04)
  checks.push({ id: 'flags', label: 'User present + verified', detail: `UP=${up ? 1 : 0} UV=${uv ? 1 : 0}`, ok: up && uv })

  const count = signCountOf(a)
  checks.push({
    id: 'replay',
    label: 'Replay protection',
    detail: count === 0 && rec.signCount === 0 ? 'counter unsupported, nonce in message enforces single use' : `signCount ${count} > ${rec.signCount}`,
    ok: (count === 0 && rec.signCount === 0) || count > rec.signCount,
  })

  const signed = concat(a.authenticatorData, sha256(a.clientDataJSON))
  let sigOk = false
  try {
    sigOk = p256.verify(a.signatureRaw, signed, fromB64(rec.publicKey), { prehash: true, lowS: true })
  } catch {
    sigOk = false
  }
  checks.push({ id: 'sig', label: 'P-256 signature', detail: 'authData ‖ sha256(clientDataJSON), low-S', ok: sigOk })

  return checks
}

export function signCountOf(a: Assertion) {
  if (a.authenticatorData.length < 37) return 0
  return new DataView(a.authenticatorData.buffer, a.authenticatorData.byteOffset).getUint32(33)
}

/** Turns WebAuthn DOMExceptions into an actionable sentence. */
export function explainPasskeyError(e: unknown): { title: string; body?: string } {
  const name = e instanceof Error ? e.name : ''
  const msg = e instanceof Error ? e.message : String(e)
  switch (name) {
    case 'WrongPin':
      return { title: 'Wrong PIN', body: msg }
    case 'PinLocked':
      return { title: 'PIN locked for now', body: msg }
    case 'NotOnPhone':
      return {
        title: 'Use your phone',
        body: 'A password manager answered instead of your phone. In the prompt choose “Use a phone or tablet” and scan the QR code. If a password-manager extension opens instead, cancel it or turn off its passkey option for this site. Then delete the fingerprint or face sign-in it just saved.',
      }
    case 'NotAllowedError':
      return {
        title: 'Fingerprint or face check closed',
        body: 'The prompt was dismissed or timed out. On a computer, scan the QR code with your phone and keep Bluetooth on for both devices, or use a browser key with a PIN.',
      }
    case 'SecurityError':
      return /^[\d.]+$|^\[.*\]$/.test(location.hostname)
        ? {
            title: 'Fingerprint or face sign-in doesn’t work on an IP address',
            body: `Open ${location.protocol}//localhost${location.port ? ':' + location.port : ''} instead. WebAuthn needs a domain name.`,
          }
        : { title: 'Fingerprint or face sign-in needs a secure address', body: `This page is on ${location.origin}. Open Klyro over https, or on localhost during development.` }
    case 'InvalidStateError':
      return { title: 'Already set up', body: 'This authenticator already has Klyro set up. Sign in with it instead.' }
    case 'NotSupportedError':
      return { title: 'No compatible authenticator', body: 'This device can’t set up Klyro sign-in. Use a security key or a browser key with a PIN.' }
    case 'AbortError':
      return { title: 'Fingerprint or face check cancelled' }
    default:
      return { title: 'Something went wrong', body: msg }
  }
}
