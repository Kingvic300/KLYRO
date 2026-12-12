/**
 * "Log in with Klyro" on your server (Node, no framework).
 *
 * Flow: your server issues a login message (domain, random nonce, expiry) and stores it as
 * pending. The browser signs it with `klyro.signMessage(message)` from @klyro/sdk/connect and
 * POSTs the result back. Your server then checks, in order: this is the exact message it issued
 * for this domain, it has not expired, the nonce has not been used before, and the signature is
 * valid for this app and account. Only then do you create a session.
 *
 * Modes:
 *   npx tsx sdk/examples/login-server.ts
 *     Fixture demo (no API key, no network): signs with a throwaway PIN browser key and checks a
 *     valid login, a wrong message and a replay. Exits 0 only if all three behave.
 *   npx tsx sdk/examples/login-server.ts --fixture fixture.json
 *     Verifies one SignedMessage from a JSON fixture, locally (see fixtureVerifier). Exits 0 only
 *     if the first submission is accepted and the second (replay) is rejected.
 *   KLYRO_API_KEY=... npx tsx sdk/examples/login-server.ts
 *     Real server on http://127.0.0.1:${PORT:-8788}: GET /login/challenge, POST /login.
 *     Optional env: LOGIN_DOMAIN, PORT.
 *
 * In your app, import from the package (`@klyro/sdk/connect/server`, `@klyro/sdk/connect`).
 * The relative `../src/` imports below let this example run in the repo before a build.
 *
 * The pending-login store here is a Map: fine for one process demo. In production keep it in
 * your database or Redis, with the expiry as the row TTL, and delete the nonce atomically
 * (a nonce is consumed by the first submission that presents it, success or failure).
 */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { p256 } from '@noble/curves/nist.js'
import { KlyroServer, messageChallenge } from '../src/connect-server.js'
import type { SignedMessage } from '../src/connect.js'
import { createBrowserKey, signWithPasskey, verifyAssertion, type PasskeyRecord } from '../src/passkey.js'
import { fromB64, fromB64url, toB64url } from '../src/bytes.js'

export type LoginResult = { ok: true; address: string } | { ok: false; reason: string }
export interface LoginMessageParts {
  domain: string
  nonce: string
  expiresAt: number
}

/** The message a user signs to log in. One `label: value` per line so the server can parse it back. */
export function buildLoginMessage(domain: string, nonce: string, expiresAt: number): string {
  if (!domain || /\s/.test(domain)) throw new Error('domain must be a host name with no spaces')
  if (!/^[A-Za-z0-9_-]+$/.test(nonce)) throw new Error('nonce must be base64url')
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) throw new Error('expiresAt must be unix seconds')
  return `Log in to ${domain}\nDomain: ${domain}\nNonce: ${nonce}\nExpires: ${expiresAt}`
}

/** Parses a message built by buildLoginMessage. Returns null for anything else. */
export function parseLoginMessage(message: string): LoginMessageParts | null {
  const m = /^Log in to \S+\nDomain: (\S+)\nNonce: ([A-Za-z0-9_-]+)\nExpires: (\d+)$/.exec(message)
  if (!m) return null
  const expiresAt = Number(m[3])
  if (!Number.isSafeInteger(expiresAt)) return null
  return { domain: m[1], nonce: m[2], expiresAt }
}

export interface LoginHandlerOptions {
  /** Your app's domain, put in the message and checked on every login. */
  domain: string
  /** The signature check: `KlyroServer.verifyMessage` in production, a local stub in fixture mode. */
  verifyMessage: (signed: SignedMessage) => Promise<boolean>
  /** Seconds a login message stays valid. Default 300 (5 minutes). */
  ttlSecs?: number
  /** Unix-seconds clock. Injectable for tests. */
  now?: () => number
}

/**
 * Issues login messages and verifies submissions against them.
 * A message is only ever accepted if it is byte-for-byte the pending message this server issued
 * for the configured domain, presented before its expiry, with a nonce presented for the first
 * time, and a signature the injected verifier accepts.
 */
export function createLoginHandler(opts: LoginHandlerOptions) {
  const pending = new Map<string, { message: string; expiresAt: number }>()
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000))
  const ttlSecs = opts.ttlSecs ?? 300
  const prune = () => {
    const t = now()
    for (const [nonce, p] of pending) if (p.expiresAt < t) pending.delete(nonce)
  }
  return {
    /** A fresh login message: random 32-byte nonce, stored server-side until expiry or first use. */
    issue() {
      prune()
      const nonce = toB64url(crypto.getRandomValues(new Uint8Array(32)))
      const expiresAt = now() + ttlSecs
      const message = buildLoginMessage(opts.domain, nonce, expiresAt)
      pending.set(nonce, { message, expiresAt })
      return { message, nonce, expiresAt }
    },
    /** Registers a message built elsewhere as pending. Fixture mode only; production uses issue(). */
    expect(message: string) {
      const parsed = parseLoginMessage(message)
      if (!parsed) throw new Error('not a login message')
      pending.set(parsed.nonce, { message, expiresAt: parsed.expiresAt })
    },
    async verify(signed: SignedMessage): Promise<LoginResult> {
      const fail = (reason: string): LoginResult => ({ ok: false, reason })
      if (!signed || typeof signed.message !== 'string' || typeof signed.address !== 'string' || !signed.assertion) return fail('malformed')
      const parsed = parseLoginMessage(signed.message)
      if (!parsed) return fail('malformed_message')
      if (parsed.domain !== opts.domain) return fail('wrong_domain')
      const expected = pending.get(parsed.nonce)
      if (!expected) return fail('unknown_or_replayed_nonce')
      pending.delete(parsed.nonce) // single use: consumed even if a later check fails
      if (expected.message !== signed.message) return fail('message_mismatch')
      if (now() > expected.expiresAt) return fail('expired')
      prune()
      if (!(await opts.verifyMessage(signed))) return fail('bad_signature')
      return { ok: true, address: signed.address }
    },
  }
}

/* ---------------------------------------------------------- fixture mode (offline) */

/** Accepts base64url (what the popup sends) or standard base64, like the Klyro backend does. */
function decodeB64Any(s: string): Uint8Array {
  const clean = s.trim()
  return /^[A-Za-z0-9_-]*={0,2}$/.test(clean) ? fromB64url(clean) : fromB64(clean)
}

/**
 * Stands in for Klyro's server in fixture mode: the signature must verify with the fixture
 * passkey, and that passkey must be the one registered to the fixture account. Production code
 * must not copy this: verifying against a client-supplied public key proves nothing about the
 * account, which is why the real mode calls KlyroServer.verifyMessage instead.
 */
function fixtureVerifier(fixture: { appId: string; address: string; publicKey: string; rpId: string; origin: string }) {
  const sameKey = (a: string, b: string) => {
    try {
      const x = decodeB64Any(a)
      const y = decodeB64Any(b)
      return x.length === y.length && x.every((v, i) => v === y[i])
    } catch {
      return false
    }
  }
  return async (signed: SignedMessage): Promise<boolean> => {
    if (signed.address !== fixture.address || !sameKey(signed.publicKey, fixture.publicKey)) return false
    try {
      const der = decodeB64Any(signed.assertion.signature)
      const sig = p256.Signature.fromBytes(der, 'der')
      const compact = (sig.hasHighS() ? new p256.Signature(sig.r, p256.Point.Fn.ORDER - sig.s) : sig).toBytes('compact')
      const rec: PasskeyRecord = { credentialId: signed.assertion.credentialId, publicKeySpki: '', publicKey: signed.publicKey, rpId: fixture.rpId, label: 'fixture', createdAt: 0, signCount: 0 }
      const checks = await verifyAssertion(
        rec,
        {
          challenge: messageChallenge(fixture.appId, signed.message),
          authenticatorData: decodeB64Any(signed.assertion.authenticatorData),
          clientDataJSON: decodeB64Any(signed.assertion.clientDataJSON),
          signatureDer: der,
          signatureRaw: compact,
          credentialId: signed.assertion.credentialId,
        },
        { origin: fixture.origin },
      )
      return checks.every((c) => c.ok)
    } catch {
      return false
    }
  }
}

/** Signs a login message the way the Klyro popup does (see ConnectPopup): base64url fields, DER signature. */
async function signFixtureLogin(rec: PasskeyRecord, message: string, appId: string, address: string): Promise<SignedMessage> {
  const a = await signWithPasskey(rec, new TextEncoder().encode(`KLYRO_MESSAGE_V1\napp:${appId}\n${message}`), FIXTURE_PIN)
  return {
    address,
    message,
    publicKey: rec.publicKey,
    assertion: {
      credentialId: a.credentialId,
      authenticatorData: toB64url(a.authenticatorData),
      clientDataJSON: toB64url(a.clientDataJSON),
      signature: toB64url(a.signatureDer),
    },
  }
}

const FIXTURE_PIN = '2580' // throwaway PIN for the fixture browser key only; never a real credential
const FIXTURE_ADDRESS = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE' // dummy address, fixture only

async function fixtureDemo() {
  const appId = 'app_fixture000000000000000000000'
  const domain = 'acme.example'
  const rec = await createBrowserKey('Fixture login', FIXTURE_PIN)
  const handler = createLoginHandler({
    domain,
    verifyMessage: fixtureVerifier({ appId, address: FIXTURE_ADDRESS, publicKey: rec.publicKey, rpId: rec.rpId, origin: `https://${rec.rpId}` }),
  })

  const signed = await signFixtureLogin(rec, handler.issue().message, appId, FIXTURE_ADDRESS)
  const valid = await handler.verify(signed)
  console.log(valid.ok ? `valid: accepted address=${valid.address}` : `valid: rejected (${valid.reason})`)

  const tampered = await signFixtureLogin(rec, handler.issue().message, appId, FIXTURE_ADDRESS)
  const wrong = await handler.verify({ ...tampered, message: tampered.message.replace(`Domain: ${domain}`, 'Domain: evil.example') })
  console.log(wrong.ok ? `wrong message: accepted address=${wrong.address}` : `wrong message: rejected (${wrong.reason})`)

  const replay = await handler.verify(signed)
  console.log(replay.ok ? `replay: accepted address=${replay.address}` : `replay: rejected (${replay.reason})`)

  const passed = valid.ok && !wrong.ok && !replay.ok
  console.log(passed ? 'fixture demo: passed' : 'fixture demo: FAILED')
  process.exitCode = passed ? 0 : 1
}

interface LoginFixture {
  appId: string
  domain: string
  address: string
  publicKey: string
  rpId: string
  origin: string
  expectedMessage: string
  signed: SignedMessage
  submitTwice?: boolean
}

async function fixtureFile(path: string) {
  const fixture = JSON.parse(await readFile(path, 'utf8')) as LoginFixture
  const handler = createLoginHandler({ domain: fixture.domain, verifyMessage: fixtureVerifier(fixture) })
  handler.expect(fixture.expectedMessage)
  const first = await handler.verify(fixture.signed)
  console.log(first.ok ? `first: accepted address=${first.address}` : `first: rejected (${first.reason})`)
  let replayRejected = fixture.submitTwice === false
  if (fixture.submitTwice !== false) {
    const second = await handler.verify(fixture.signed)
    replayRejected = !second.ok
    console.log(second.ok ? `second (replay): accepted address=${second.address}` : `second (replay): rejected (${second.reason})`)
  }
  process.exitCode = first.ok && replayRejected ? 0 : 1
}

/* ---------------------------------------------------------- real server mode */

async function serve() {
  const apiKey = process.env.KLYRO_API_KEY
  if (!apiKey) {
    console.error('KLYRO_API_KEY is required for server mode. Run without it (and without --server) for the fixture demo.')
    process.exitCode = 2
    return
  }
  const klyro = new KlyroServer({ apiKey })
  const handler = createLoginHandler({
    domain: process.env.LOGIN_DOMAIN ?? 'acme.example',
    verifyMessage: (signed) => klyro.verifyMessage(signed),
  })
  const port = Number(process.env.PORT ?? 8788)
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }
    void (async () => {
      try {
        if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true })
        if (req.method === 'GET' && req.url === '/login/challenge') return send(200, handler.issue())
        if (req.method === 'POST' && req.url === '/login') {
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of req) {
            size += (chunk as Buffer).length
            if (size > 65_536) return send(413, { ok: false, reason: 'too_large' })
            chunks.push(chunk as Buffer)
          }
          const signed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as SignedMessage
          const result = await handler.verify(signed)
          // Only now, after every check above passed, would you create your app session for result.address.
          return send(result.ok ? 200 : 401, result)
        }
        return send(404, { ok: false, reason: 'not_found' })
      } catch {
        return send(400, { ok: false, reason: 'malformed' })
      }
    })()
  })
  server.listen(port, '127.0.0.1', () => console.log(`login server listening on http://127.0.0.1:${port} (GET /login/challenge, POST /login)`))
}

/* ---------------------------------------------------------- entry point */

async function main(argv: string[]) {
  const at = argv.indexOf('--fixture')
  if (at >= 0) {
    const path = argv[at + 1]
    if (!path) throw new Error('--fixture needs a path, e.g. --fixture fixture.json')
    return fixtureFile(path)
  }
  if (argv.includes('--server') || process.env.KLYRO_API_KEY) return serve()
  return fixtureDemo()
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e)
    process.exitCode = 1
  })
}
