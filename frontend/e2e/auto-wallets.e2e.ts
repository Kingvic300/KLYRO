/**
 * Wallets that make themselves, in a real browser at phone size with a stand-in API and a virtual authenticator: two ordinary
 * unlocks, one prompt each, and Bitcoin, Solana and Gno.land are there. No secret is sent with the sign-in.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/auto-wallets.e2e.ts
 */
import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const have: Record<string, string | null> = { btc: null, sol: null, gno: null }
const verified: any[] = []
let code: { btc: boolean; gno: boolean } | null = null
function answer(method: string, path: string, body: any): [number, unknown] {
  const coin = path.match(/\/(btc|sol|gno)$/)?.[1]
  if (coin) {
    if (method === 'PUT') have[coin] = body.address
    return [200, { enabled: true, address: have[coin], sats: 0, pendingSats: 0, sol: '0', usdc: '0', usdt: '2500000', balanceKnown: true }]
  }
  if (path.endsWith('/recovery-code')) return [200, { code }]
  if (path.endsWith('/passkey-vaults')) return [200, { items: [] }]
  if (path === '/v1/stellar/auth/challenge') return [200, { id: 'c1', nonce: Buffer.alloc(32, 5).toString('base64url') }]
  if (path === '/v1/stellar/auth/verify') return verified.push(body), [200, { token: 't' }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'testnet', tokens: [] }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '3' }, wasmHash: null }]
  return [404, { error: 'not in this test' }]
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', serviceWorkers: 'block' })
  await ctx.route('http://klyro.test/**', async (r) => {
    const q = r.request()
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const [status, json] = answer(q.method(), new URL(q.url()).pathname, q.postData() ? q.postDataJSON() : null)
    return r.fulfill({ status, headers, json })
  })
  await ctx.addInitScript(`(() => { const get = navigator.credentials.get.bind(navigator.credentials); window.prompts = 0; navigator.credentials.get = (o) => (window.prompts++, get(o)) })()`)
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true } } as never)
  await page.goto('/')
  await page.evaluate(`navigator.credentials.create({ publicKey: { rp: { name: 'Klyro', id: 'localhost' }, user: { id: new Uint8Array(16), name: 'a', displayName: 'a' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, extensions: { prf: {} } } }).then(() => true)`)
  const c = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials[0]!
  const spki = createPublicKey(createPrivateKey({ key: Buffer.from(c.privateKey, 'base64'), format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' })
  const raw = spki.subarray(-65)
  const rec = { kind: 'webauthn', credentialId: Buffer.from(c.credentialId, 'base64').toString('base64url'), publicKeySpki: spki.toString('base64'), publicKey: Buffer.concat([Buffer.from([raw[64]! & 1 ? 3 : 2]), raw.subarray(1, 33)]).toString('base64'), rpId: 'localhost', label: 'My phone', createdAt: Date.now(), signCount: 0 }

  const unlock = async () => {
    const before = verified.length
    await page.evaluate(`(() => {
      sessionStorage.clear()
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: ${JSON.stringify(rec)}, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: Date.now() }, stellar: { address: '${WALLET}', createdAt: Date.now() }, locked: true }))
    })()`)
    await page.goto('/app')
    await page.waitForTimeout(1500)
    if (verified.length === before) await page.getByRole('button', { name: /unlock|fingerprint|face/i }).first().click()
    for (let i = 0; i < 100 && verified.length === before; i++) await page.waitForTimeout(100)
    assert.equal(verified.length, before + 1, 'one sign-in')
    assert.equal(await page.evaluate('window.prompts'), 1, 'one prompt')
    await page.waitForTimeout(3000)
  }
  await unlock()
  assert.deepEqual(have, { btc: null, sol: null, gno: null })
  console.log('ok   the first unlock only takes note')
  await unlock()
  assert.match(have.btc ?? '', /^bc1q/)
  assert.match(have.gno ?? '', /^g1/)
  assert.ok(have.sol && have.sol.length >= 32)
  console.log('ok   the second makes Bitcoin, Solana and Gno.land, one prompt each time')
  for (const v of verified) assert.deepEqual(Object.keys(v.assertion).sort(), ['authenticatorData', 'clientDataJSON', 'credentialId', 'signature'])
  assert.equal(await page.evaluate(`!!localStorage.getItem('klyro.auto.done.${WALLET}')`), true)
  console.log('ok   no secret goes with the sign-in, and it stops asking')

  const popup = page.getByRole('dialog', { name: /Protect your/ })
  const receive = async (net: string) => {
    await page.goto(`/app/receive?net=${net}`)
    await page.getByText(have[net]!).first().waitFor({ state: 'attached' })
    await page.waitForTimeout(1200)
  }
  for (const net of ['btc', 'sol', 'gno']) {
    await receive(net)
    await popup.waitFor()
    // Money this wallet holds as USDT, and what it needs to move it.
    if (net === 'sol') await page.getByText('Receive a little SOL here before you send your USDT.').waitFor({ state: 'attached' })
    if (net === 'btc') await page.screenshot({ path: process.argv[2] ?? '/tmp/klyro-protect-first.png' })
  }
  await popup.getByRole('button', { name: 'Not now' }).click()
  await receive('btc')
  assert.equal(await popup.count(), 0, 'put off')
  await page.evaluate(`localStorage.removeItem('klyro.protectFirst.${WALLET}')`)
  code = { btc: true, gno: false }
  await receive('sol')
  assert.equal(await popup.count(), 0, 'covered')
  await receive('gno')
  await popup.getByRole('link', { name: 'Make a recovery code' }).click()
  await page.waitForURL('**/app/security/recovery')
  console.log('ok   opening an unprotected address asks for a recovery code, not when covered or just put off')

  // A new account's own prompt is the first of the two, where the phone gives the secret that early.
  const fresh = (await page.evaluate(`import('/src/lib/autoAsk.ts').then(async (m) => {
    const rec = await m.createAccountPasskey('New')
    await new Promise((r) => setTimeout(r, 1500))
    return { made: !!rec.credentialId, seen: localStorage.getItem('klyro.auto.seen.' + rec.credentialId) }
  })`)) as { made: boolean; seen: string | null }
  assert.ok(fresh.made)
  console.log(fresh.seen ? 'ok   signup counts as the first check' : 'ok   signup works; this browser gives no secret at signup, so two sign-ins are needed')
} finally {
  await browser.close()
}
