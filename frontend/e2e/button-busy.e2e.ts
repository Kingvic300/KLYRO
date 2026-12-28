/**
 * A button shows that it is working. "I've sent ₦…" on the naira purchase rings while the order is checked, takes one tap
 * however many times it is pressed, keeps its colour and size, then opens the confirmation. Stand-in API.
 *
 *   In frontend/:
 *   VITE_KLYRO_API=http://klyro.test npx vite build --outDir /tmp/klyro-busy
 *   npx vite preview --outDir /tmp/klyro-busy --port 5197     (another terminal)
 *   WEB=http://localhost:5197 npx tsx e2e/button-busy.e2e.ts     (SHOT=/some/file.png keeps a picture of the ring)
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5197'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const order = {
  id: 'o1', amountUsdc: '1.4', feeUsdc: '0.01', deliverUsdc: '1.39', amountNgn: '1995', linqFeeNgn: null, rate: '1393',
  payTo: { bank: 'Test Bank', accountNumber: '0123456789', accountName: 'KLYRO TEST' },
  expiresAt: new Date(Date.now() + 1_800_000).toISOString(), status: 'awaiting_payment', deliveredTx: null, error: null, createdAt: new Date().toISOString(),
}
function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path.endsWith('/state'))
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '2', XLM: '30' }, wasmHash: null }
  if (path === '/v1/stellar/onramp/options') return { enabled: true, rate: 1393, feeBps: 100, minNgn: 1000, maxNgn: 1_000_000 }
  if (path.endsWith('/onramp/customer')) return { customer: { firstName: 'Ada', lastName: 'Test', email: '', phone: '', verified: true, bankName: null, accountLast4: null, bankAccountName: null, nameMatches: true } }
  if (path.endsWith('/onramp')) return { items: [order] }
  if (path.endsWith('/onramp/o1')) return { order }
  if (path.endsWith('/buy') || path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  return null
}

let checks = 0
const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
  await ctx.route((u) => u.origin !== WEB && u.origin !== 'http://klyro.test', (r) => r.abort())
  await ctx.route('http://klyro.test/**', async (r) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const path = new URL(r.request().url()).pathname
    // Slow enough to see the ring.
    if (path.endsWith('/onramp/o1')) checks++
    if (path.endsWith('/onramp/o1')) await new Promise((f) => setTimeout(f, 1_500))
    const json = answer(path)
    return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
  })
  await ctx.addInitScript((wallet) => {
    sessionStorage.setItem('klyro.session', '1')
    localStorage.setItem('klyro.tour.done', '1')
    localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
    localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
  }, WALLET)
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.goto('/app/buy', { waitUntil: 'domcontentloaded' })
  const sent = page.getByRole('button', { name: /I've sent/ })
  await sent.waitFor({ timeout: 20_000 }).catch(async (e) => {
    console.log(page.url(), (await page.evaluate(() => document.body.innerText)).slice(0, 600))
    throw e
  })
  // Clear of the menu bar at the bottom.
  await sent.evaluate((b) => b.scrollIntoView({ block: 'center' }))
  const before = await sent.boundingBox()
  assert.equal(await sent.locator('.k-spin').count(), 0, 'no ring before the tap')
  // Three quick taps: the first one counts. (The page also asks by itself, every 5 seconds.)
  const asked = checks
  await sent.evaluate((b: HTMLButtonElement) => (b.click(), b.click(), b.click()))
  await sent.locator('.k-spin').waitFor({ timeout: 1_000 })
  await page.waitForTimeout(400)
  const at = await sent.evaluate((b) => ({ busy: b.getAttribute('aria-busy'), opacity: getComputedStyle(b).opacity, rings: b.querySelectorAll('.k-spin').length }))
  assert.deepEqual(at, { busy: 'true', opacity: '1', rings: 1 })
  assert.equal(checks - asked, 1, 'one check for three taps')
  const during = await sent.boundingBox()
  // Within a pixel: the page may still be settling into place.
  assert.ok(Math.abs(during!.width - before!.width) < 1 && Math.abs(during!.height - before!.height) < 1, 'the button keeps its size')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await page.getByText('Confirming your payment').waitFor({ timeout: 5_000 })
  console.log('one ring, full colour, same size, then the confirmation')
} finally {
  await browser.close()
}
