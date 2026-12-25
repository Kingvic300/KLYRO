/**
 * The amount step of Send: a phone uses its own number keyboard (no pad on the page); a computer shows the pad, and the
 * keyboard's number keys keep working after a pad key is pressed. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/send-keypad.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-send-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const TO = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '20', XLM: '30' }, wasmHash: null }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/prices') return Object.fromEntries(['stellar', 'usd-coin', 'sui'].map((id) => [id, { usd: 1, usd_24h_change: 0 }]))
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const phone of [true, false]) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', serviceWorkers: 'block' })
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const json = answer(new URL(r.request().url()).pathname)
      return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
    })
    await ctx.addInitScript((wallet) => {
      sessionStorage.setItem('klyro.session', '1')
      // No tour and no year-end banner over it.
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    }, WALLET)
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.goto(`/app/pay?to=${TO}`)
    const box = page.locator('[data-amount]')
    await box.waitFor({ timeout: 15_000 })
    await page.waitForTimeout(800)
    assert.match((await box.getAttribute('inputmode')) ?? '', /^(numeric|decimal)$/, 'the phone keyboard must be allowed')
    const pad = page.getByRole('group', { name: 'Number pad' })
    assert.equal(await pad.count(), phone ? 0 : 1, phone ? 'no pad on a phone' : 'a pad on a computer')
    await box.click()
    await page.keyboard.type('12')
    if (!phone) {
      await pad.getByRole('button', { name: '3', exact: true }).click()
      await page.keyboard.type('4')
    }
    assert.equal(await box.inputValue(), phone ? '12' : '1234', 'pad and number keys work together')
    await page.screenshot({ path: join(SHOTS, `send-${phone ? 'phone' : 'computer'}.png`) })
    console.log(phone ? 'phone ok' : 'computer ok')
    await ctx.close()
  }
} finally {
  await browser.close()
}
