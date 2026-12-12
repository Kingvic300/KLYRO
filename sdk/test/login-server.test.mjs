import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { messageChallenge } from '../dist/connect-server.js'
import { createBrowserKey, signWithPasskey } from '../dist/passkey.js'
import { toB64url } from '../dist/bytes.js'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const enc = new TextEncoder()

/** Runs the example the way the README does. Resolves even when the example exits non-zero. */
function runExample(args) {
  return new Promise((resolve) => {
    execFile('npx', ['tsx', 'sdk/examples/login-server.ts', ...args], { cwd: root, timeout: 120_000, env: { ...process.env, KLYRO_API_KEY: '' } }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
    })
  })
}

test('messageChallenge binds the app id and the exact message', () => {
  const message = 'Log in to acme.example\nDomain: acme.example\nNonce: x\nExpires: 1'
  const want = new Uint8Array(createHash('sha256').update(`KLYRO_MESSAGE_V1\napp:app_test\n${message}`).digest())
  assert.deepEqual(messageChallenge('app_test', message), want)
  assert.notDeepEqual(messageChallenge('app_other', message), want)
})

test('fixture demo accepts a valid signature and rejects a wrong message and a replay', async () => {
  const { code, stdout, stderr } = await runExample([])
  assert.equal(code, 0, stdout + stderr)
  assert.match(stdout, /valid: accepted address=C[A-Z2-7]{55}/)
  assert.match(stdout, /wrong message: rejected \(wrong_domain\)/)
  assert.match(stdout, /replay: rejected \(unknown_or_replayed_nonce\)/)
  assert.match(stdout, /fixture demo: passed/)
})

const APP_ID = 'app_fixture000000000000000000000'
const DOMAIN = 'acme.example'
const ADDRESS = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE'
const rec = await createBrowserKey('Fixture login', '2580')

/** A SignedMessage in the shape the Klyro popup returns, over a login message built here. */
async function fixtureSigned(message) {
  const a = await signWithPasskey(rec, enc.encode(`KLYRO_MESSAGE_V1\napp:${APP_ID}\n${message}`), '2580')
  return {
    address: ADDRESS,
    message,
    publicKey: rec.publicKey,
    assertion: { credentialId: a.credentialId, authenticatorData: toB64url(a.authenticatorData), clientDataJSON: toB64url(a.clientDataJSON), signature: toB64url(a.signatureDer) },
  }
}

function loginMessage() {
  const nonce = toB64url(new Uint8Array(randomBytes(32)))
  const expires = Math.floor(Date.now() / 1000) + 300
  return `Log in to ${DOMAIN}\nDomain: ${DOMAIN}\nNonce: ${nonce}\nExpires: ${expires}`
}

async function writeFixture(signed, expectedMessage) {
  const dir = await mkdtemp(join(tmpdir(), 'klyro-login-'))
  const path = join(dir, 'fixture.json')
  await writeFile(path, JSON.stringify({ appId: APP_ID, domain: DOMAIN, address: ADDRESS, publicKey: rec.publicKey, rpId: rec.rpId, origin: `https://${rec.rpId}`, expectedMessage, signed, submitTwice: true }))
  return path
}

test('fixture file: a valid signature is accepted once and its replay is rejected', async () => {
  const message = loginMessage()
  const path = await writeFixture(await fixtureSigned(message), message)
  const { code, stdout, stderr } = await runExample(['--fixture', path])
  assert.equal(code, 0, stdout + stderr)
  assert.match(stdout, /first: accepted address=C[A-Z2-7]{55}/)
  assert.match(stdout, /second \(replay\): rejected \(unknown_or_replayed_nonce\)/)
})

test('fixture file: a wrong message is rejected', async () => {
  const message = loginMessage()
  const signed = await fixtureSigned(message)
  const tampered = { ...signed, message: message.replace(`Domain: ${DOMAIN}`, 'Domain: evil.example') }
  const path = await writeFixture(tampered, message)
  const { code, stdout } = await runExample(['--fixture', path])
  assert.notEqual(code, 0)
  assert.match(stdout, /first: rejected \(wrong_domain\)/)
})
