/**
 * Buying airtime, in a real browser with a stand-in API: numbers written any way, the wrong network, recent numbers, and a balance that is
 * too small. Nothing real is sent: it stops at the order.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/airtime.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-airtime-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const PUB = 'BGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU='
const shot = async (p: Page, name: string) => {
  assert.ok(await p.evaluate('document.documentElement.scrollWidth <= innerWidth'), `${name}: wider than the screen`)
  await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}
const bill = (id: string, product: string, customerId: string, status = 'delivered') => ({ id, category: 'airtime', product, customerId, amountNgn: 500, amountUsdc: '0.34', status, token: null, error: null, refundTx: null, createdAt: '2026-12-29T10:00:00Z' })
let ordered: any = null
function answer(method: string, path: string, body: any): [number, unknown] {
  if (path === '/v1/stellar/bills/catalog') return [200, { provider: 'linq', ngnPerUsd: 1500, needsCustomer: true, items: ['MTN', 'Airtel', 'Glo', '9mobile'].map((n) => ({ id: `linq-airtime:${n}`, category: 'airtime', name: `${n} airtime`, provider: n, amountNgn: null, customer: 'phone' })) }]
  if (path === `/v1/stellar/accounts/${WALLET}/bills` && method === 'GET') return [200, { items: [bill('b1', 'Glo airtime', '08031110000'), bill('b2', 'Airtel airtime', '08021234567'), bill('b3', 'MTN airtime', '08061234567', 'refunded')] }]
  if (path === `/v1/stellar/accounts/${WALLET}/bills`) return (ordered = body), [400, { error: 'Stopped by the test.', code: 'bad_request' }]
  if (path.endsWith('/onramp/customer')) return [200, { customer: { firstName: 'Ada', lastName: 'Obi', email: 'a@b.test', phone: '0', verified: true, bankName: null, accountLast4: null, bankAccountName: null, nameMatches: true } }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '3' }, wasmHash: null }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'testnet', tokens: [] }]
  if (path === '/v1/stellar/auth/challenge') return [200, { id: 'c1', nonce: 'n' }]
  if (path === '/v1/stellar/auth/verify') return [200, { token: 't' }]
  return [404, { error: 'not in this test' }]
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const [kind, viewport] of [['phone', { width: 390, height: 844 }], ['computer', { width: 1280, height: 900 }]] as const) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport, serviceWorkers: 'block' })
    await ctx.route('http://klyro.test/**', async (r) => {
      const q = r.request()
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const [status, json] = answer(q.method(), new URL(q.url()).pathname, q.postData() ? q.postDataJSON() : null)
      return r.fulfill({ status, headers, json })
    })
    const page = await ctx.newPage()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.goto('/')
    await page.evaluate(`(() => {
      const rec = { kind: 'webauthn', credentialId: 'AAAA', publicKeySpki: '', publicKey: '${PUB}', rpId: 'localhost', label: 'p', createdAt: 1, signCount: 0 }
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: rec, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: Date.now() }, stellar: { address: '${WALLET}', createdAt: Date.now() }, locked: false, unlockedAt: Date.now() }))
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 1e9, address: '${WALLET}' }))
    })()`)
    await page.goto('/app/bills')
    const number = page.getByLabel('Phone number')
    const amount = page.getByLabel('Amount')
    const network = (n: string) => page.getByRole('button', { name: new RegExp(`${n}$`), pressed: true })

    // Pasted with the country code: the same number, and its network.
    await number.fill('+234 802 123 4567')
    assert.equal(await number.inputValue(), '08021234567')
    await network('Airtel').waitFor()
    await number.fill('080312')
    await amount.fill('500')
    await page.getByRole('button', { name: 'Check the phone number' }).click({ force: true })
    await page.getByText(/11-digit Nigerian mobile number/).first().waitFor()
    assert.equal(ordered, null)

    // One tap on a number paid before, with the network that delivered, though its prefix says another.
    await number.fill('')
    assert.equal(await page.getByRole('button', { name: /08061234567$/ }).count(), 0, 'a refunded one is not offered')
    await page.getByRole('button', { name: /08031110000$/ }).click()
    await network('Glo').waitFor()
    await page.getByText(/looks like an MTN number/).waitFor()
    await shot(page, `${kind}-ported`)
    await page.getByRole('button', { name: 'Use MTN' }).click()
    await network('MTN').waitFor()

    // More than there is: said here, with a way to add money.
    await amount.fill('9000')
    await page.getByText(/You have 5 USDC/).first().waitFor()
    await page.getByRole('link', { name: 'Add money' }).waitFor()
    await shot(page, `${kind}-short`)
    await amount.fill('500')
    await page.getByRole('button', { name: 'Buy ₦500 MTN airtime' }).click()
    for (let i = 0; i < 50 && !ordered; i++) await page.waitForTimeout(100)
    assert.deepEqual(ordered, { productId: 'linq-airtime:MTN', customerId: '08031110000', amountNgn: 500 })
    ordered = null
    console.log(`ok   ${kind}`)
    await ctx.close()
  }
} finally {
  await browser.close()
}
