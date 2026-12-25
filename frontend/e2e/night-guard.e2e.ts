/**
 * Night guard in a real browser at phone size, with a stand-in API and a virtual passkey: turned on after a passkey
 * check, a payment it refuses kept for the morning, that payment cancelled, and a change that waits for the morning.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/night-guard.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-night-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const FRIEND = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
const MORNING = new Date(Date.now() + 5 * 3_600_000).toISOString()
const step = (s: string) => console.log('ok  ', s)
const shot = async (p: Page, name: string) => {
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: wider than the screen`)
  await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

type Body = Record<string, unknown>
let fresh = false
let settings: Body | null = null
let pending: Body | null = null
let held: Body[] = []
const guard = () => ({ settings, pending, tonight: settings?.on ? { endsAt: MORNING, spentUsd: '12.00' } : null, held })
const state = () => ({ address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '500', XLM: '3' }, wasmHash: null })

function answer(method: string, path: string, body: Body): [number, unknown] {
  if (path === '/v1/email-recovery') return [200, { enabled: true }]
  if (path === '/v1/email-recovery/start') return [200, { id: 'request-1' }]
  if (path === '/v1/email-recovery/verify') return [200, { wallet: WALLET }]
  if (path.startsWith('/v1/wallet/recovery/')) return [200, { wallet: WALLET, starknet: null, pending: null, networks: { stellar: null, starknet: null } }]
  if (path === '/v1/stellar/auth/challenge') return [200, { id: 'c1', nonce: Buffer.alloc(32, 7).toString('base64url') }]
  if (path === '/v1/stellar/auth/verify') return (fresh = true), [200, { token: 't' }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'testnet', tokens: [] }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, state()]
  if (path.endsWith('/night-guard')) {
    if (method === 'PUT') {
      if (!fresh) return [403, { error: 'Confirm it’s you with your fingerprint or face first.', code: 'confirm_identity' }]
      if (settings?.on) pending = JSON.stringify(body) === JSON.stringify(settings) ? null : { ...body, at: MORNING }
      else settings = body
    }
    return [200, guard()]
  }
  if (path.endsWith('/night-guard/held')) return held.push({ id: 'h1', ...body, status: 'waiting', releaseAt: MORNING }), [201, held[0]]
  if (path.endsWith('/night-guard/held/h1')) return (held = []), [200, { ok: true }]
  if (path === '/v1/stellar/prepare')
    return [200, { id: null, payload: null, blocked: true, preview: { kind: 'transfer', title: 'Send 80 USDC', summary: 'You’re sending 80 USDC.', network: 'testnet', effects: [{ asset: 'USDC', delta: '-80', counterparty: FRIEND }], feePaidBy: 'Klyro', fee: null, risks: [{ level: 'block', code: 'night_guard', title: 'Your night guard is on', explain: 'You let $50.00 leave your wallet between 23:00 and 06:00, and $12.00 already has. This is $80.00. Send it after 06:00.' }] } }]
  if (process.env.DEBUG) console.log('[no answer]', method, path)
  return [404, { error: 'not in this test' }]
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', serviceWorkers: 'block' })
  await ctx.route('http://klyro.test/**', async (r) => {
    const q = r.request()
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const [status, json] = answer(q.method(), new URL(q.url()).pathname, q.postData() ? q.postDataJSON() : {})
    return r.fulfill({ status, headers, json })
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(6_000)
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })

  // The recovery page makes a real passkey; the wallet is then signed in with it.
  await page.goto('/recover-wallet')
  await page.getByLabel('Your email').fill('v@example.com')
  await page.getByRole('button', { name: /send the code/ }).click()
  await page.getByLabel('Code from the email').fill('123456')
  await page.getByRole('button', { name: 'Start recovery' }).click()
  await page.waitForFunction(() => !!localStorage.getItem('klyro.recovering'))
  await page.evaluate((w) => {
    const rec = JSON.parse(localStorage.getItem('klyro.recovering')!).rec
    localStorage.removeItem('klyro.recovering')
    sessionStorage.setItem('klyro.session', '1')
    localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: rec, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: Date.now() }, stellar: { address: w, createdAt: Date.now() }, locked: false, unlockedAt: Date.now() }))
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 1e9, address: w }))
  }, WALLET)

  await page.goto('/app/security/lock')
  const toggle = page.getByRole('switch', { name: 'Night guard' })
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await shot(page, '1-off')
  await toggle.click()
  await page.getByText(/\$12 of \$50 has gone out tonight/).waitFor()
  assert.ok(fresh, 'the passkey was asked for')
  assert.deepEqual({ ...settings, tz: '' }, { on: true, startMin: 1380, endMin: 360, tz: '', limitUsd: '50' })
  await shot(page, '2-on')
  step('off at first; turned on only after a passkey check')

  await page.goto(`/app/pay?to=${FRIEND}&amount=80&asset=USDC`)
  await page.getByRole('button', { name: /Review payment/ }).click()
  await page.getByText('Your night guard is on').waitFor()
  await page.screenshot({ path: join(SHOTS, '3-refused.png') })
  await page.getByRole('button', { name: 'Keep for the morning' }).click()
  await page.getByText('Waiting for the morning').first().waitFor()
  assert.deepEqual(held.map((h) => [h.to, h.amount]), [[FRIEND, '80']])
  step('a payment it refuses can be kept for the morning')

  await page.goto('/app/security/lock')
  await page.getByText(/Waiting until/).waitFor()
  await shot(page, '4-waiting')
  await page.getByRole('listitem').filter({ hasText: 'Waiting until' }).getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Yes, cancel' }).click()
  await page.getByText('Cancelled').first().waitFor()
  assert.equal(held.length, 0)
  step('and cancelled')

  await page.goto('/app/security/lock')
  await toggle.click()
  await page.getByText(/night guard turns off/).waitFor()
  assert.equal(settings!.on, true)
  await shot(page, '5-change-waits')
  await page.getByRole('button', { name: 'Cancel this change' }).click()
  await page.getByText(/night guard turns off/).waitFor({ state: 'detached' })
  step('turning it off at night waits, and can be called off')
} catch (e) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(SHOTS, 'failed.png'), fullPage: true }).catch(() => {})
  throw e
} finally {
  await browser.close()
}
