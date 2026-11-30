/**
 * Klyro Connect in a browser: a third-party page on another origin uses @klyro/sdk/connect.
 * The popup creates a wallet with a passkey (an embedded wallet; the user never visits Klyro
 * first), connects, and signs a message that the app's server verifies with its API key.
 * Chrome's virtual WebAuthn authenticator stands in for a real one.
 *
 * Needs the app running (npm run server with STELLAR_* set, npm run dev) and the SDK built:
 *   npx tsx e2e/connect.e2e.ts
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, type Page } from 'playwright-core'
import { VirtualPasskey } from '../../backend/test/virtual-passkey'

const WEB = process.env.KLYRO_WEB ?? 'http://localhost:5180'
const API = `${WEB}/api`
const HOST_PORT = 5199
const HOST = `http://localhost:${HOST_PORT}`
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SDK = join(import.meta.dirname, '../../sdk/dist')
const step = (name: string, data: Record<string, unknown> = {}) => console.log(`✔ ${name}`, JSON.stringify(data))

async function json(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', origin: WEB, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  const j = (await r.json()) as Record<string, any>
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(j)}`)
  return j
}

/** A developer: a Klyro account (virtual passkey, through the API) that registers an app for HOST. */
async function developerApp() {
  const pk = new VirtualPasskey({ origin: WEB })
  const pub = Buffer.from(pk.publicKey).toString('base64')
  const { address } = await json('POST', '/v1/stellar/accounts', { publicKey: pub, credentialId: pk.credentialId, label: 'Dev laptop' })
  const ch = await json('POST', '/v1/stellar/auth/challenge', { address })
  const { token } = await json('POST', '/v1/stellar/auth/verify', { id: ch.id, publicKey: pub, assertion: pk.assert(Buffer.from(ch.challenge, 'base64url')) })
  return json('POST', `/v1/stellar/accounts/${address}/apps`, { name: 'Chess Arena', origins: [HOST] }, { authorization: `Bearer ${token}` }) as Promise<{ id: string; apiKey: string }>
}

/** The third-party site: one page that loads the SDK and exposes buttons. */
function hostSite(appId: string) {
  const page = `<!doctype html><meta charset="utf-8"><title>Chess Arena</title>
<button id="connect">Connect Klyro</button><button id="sign">Sign in with Klyro</button><pre id="out"></pre>
<script type="module">
  import { KlyroConnect } from '/sdk/connect.js'
  const klyro = new KlyroConnect({ appId: ${JSON.stringify(appId)}, url: ${JSON.stringify(WEB)} })
  const out = (v) => (document.getElementById('out').textContent = JSON.stringify(v))
  document.getElementById('connect').onclick = () => klyro.connect().then(out, (e) => out({ error: e.code }))
  document.getElementById('sign').onclick = () => klyro.signMessage('Log in to Chess Arena, nonce 7').then(out, (e) => out({ error: e.code }))
</script>`
  const srv = createServer((req, res) => {
    if (req.url?.startsWith('/sdk/')) {
      const f = join(SDK, req.url.slice(5).split('?')[0])
      if (!existsSync(f)) return res.writeHead(404).end()
      return res.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(f))
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(page)
  })
  return new Promise<typeof srv>((r) => srv.listen(HOST_PORT, () => r(srv)))
}

/** A virtual authenticator for one tab (they are per tab), optionally holding copied credentials. */
async function authenticator(page: Page, creds: unknown[] = []) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  for (const credential of creds) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: credential as never })
  return { cdp, authenticatorId }
}

async function main() {
  const dev = await developerApp()
  step('developer registered an app', { appId: dev.id })
  const site = await hostSite(dev.id)
  const browser = await chromium.launch({ executablePath: CHROME, headless: true })
  try {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('[host error]', e.message))
    await page.goto(HOST)

    /* Connect: the popup makes a wallet (no Klyro account yet), then answers with the address. */
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#connect')])
    const a1 = await authenticator(popup)
    popup.on('pageerror', (e) => console.log('[popup error]', e.message))
    await popup.getByRole('button', { name: 'Create wallet with passkey' }).click({ timeout: 30_000 })
    await popup.getByText(/Chess Arena wants to know your Klyro address/).waitFor({ timeout: 90_000 })
    // Keep the passkey: the popup closes itself, and authenticators are per tab.
    const { credentials } = await a1.cdp.send('WebAuthn.getCredentials', { authenticatorId: a1.authenticatorId })
    await popup.getByRole('button', { name: 'Approve with passkey' }).click()
    await page.waitForFunction(() => document.getElementById('out')!.textContent!.includes('address'), null, { timeout: 90_000 })
    const connected = JSON.parse((await page.textContent('#out'))!)
    assert.match(connected.address, /^C[A-Z2-7]{55}$/)
    step('popup created a passkey wallet and connected', connected)
    await popup.waitForEvent('close', { timeout: 10_000 }).catch(() => {}) // the SDK reuses one named popup window

    /* Sign a message in a new popup (same browser profile, so the same wallet); the app's server verifies it. */
    const [popup2] = await Promise.all([page.waitForEvent('popup'), page.click('#sign')])
    await authenticator(popup2, credentials)
    await popup2.getByText(/asks you to sign this message/).waitFor({ timeout: 30_000 })
    await popup2.getByRole('button', { name: 'Approve with passkey' }).click()
    await page.waitForFunction(() => document.getElementById('out')!.textContent!.includes('assertion'), null, { timeout: 60_000 })
    const signed = JSON.parse((await page.textContent('#out'))!)
    assert.equal(signed.address, connected.address)
    const ok = await json('POST', '/v1/connect/verify-message', signed, { 'x-klyro-key': dev.apiKey })
    assert.deepEqual(ok, { valid: true })
    const tampered = await json('POST', '/v1/connect/verify-message', { ...signed, message: 'Transfer everything' }, { 'x-klyro-key': dev.apiKey })
    assert.equal(tampered.valid, false)
    step('message signed in the popup and verified by the app server', { valid: ok.valid, tamperedValid: tampered.valid })
    await popup2.waitForEvent('close', { timeout: 10_000 }).catch(() => {})

    /* An origin the app did not register gets no answer. */
    const evil = await ctx.newPage()
    await evil.goto(`http://127.0.0.1:${HOST_PORT}`) // same page, different origin
    const [popup3] = await Promise.all([evil.waitForEvent('popup'), evil.click('#connect')])
    await popup3.getByText(/has not registered http:\/\/127\.0\.0\.1:5199/).waitFor({ timeout: 30_000 })
    step('unregistered origin refused')
  } finally {
    await browser.close()
    site.close()
  }
}

main().then(
  () => console.log('\nKlyro Connect browser e2e passed'),
  (e) => {
    console.error(e)
    process.exit(1)
  },
)
