/**
 * Coins on Home: they appear on a computer only when the list beside them leaves room, can be thrown, and come to rest. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/coin-toss.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-coin-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '2', XLM: '30', SUI: '0.8', ETH: '0.001', MON: '200', BTC: '0.001', USDT: '4', STRK: '9', BNB: '0.01' }, wasmHash: null }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  if (path === '/v1/market/gainers') return { data: ['STRK', 'ZEC', 'TRAC'].map((s) => ({ id: s, symbol: s, name: s, image: null, price: '1', change24h: 12 })) }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const [w, h, motion] of [[1536, 960, 'no-preference'], [1536, 960, 'reduce'], [390, 844, 'no-preference']] as const) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: w, height: h }, reducedMotion: motion, serviceWorkers: 'block' })
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const json = answer(new URL(r.request().url()).pathname)
      return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
    })
    await ctx.addInitScript((wallet) => {
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.theme', 'dark')
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    }, WALLET)
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.goto('/app')
    await page.getByRole('button', { name: /Show \d+ more/ }).click({ timeout: 30_000 })
    const coins = page.locator('span.cursor-grab')
    await page.waitForTimeout(500)
    if (w < 1024) {
      assert.equal(await coins.count(), 0, 'none on a phone')
      console.log(`✔ ${w}px: none`)
      await ctx.close()
      continue
    }
    assert.equal(await coins.count(), 9)
    const places = () => coins.evaluateAll((all) => all.map((e) => (e as HTMLElement).style.transform).join('|'))
    const rest = async () => {
      for (let i = 0; i < 40; i++) {
        const a = await places()
        await page.waitForTimeout(400)
        if (a === (await places())) return a
      }
      throw new Error('the coins never came to rest')
    }
    const before = await rest()
    await page.screenshot({ path: join(SHOTS, `coins-${motion}.png`) })
    const b = (await coins.nth(2).boundingBox())!
    await page.mouse.move(b.x + 30, b.y + 30)
    await page.mouse.down()
    await page.mouse.move(b.x + 120, b.y - 60, { steps: 5 })
    await page.mouse.up()
    assert.notEqual(await rest(), before, 'a thrown coin moved')
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0)
    console.log(`✔ ${w}px ${motion}: thrown, and at rest again`)
    await ctx.close()
  }
} finally {
  await browser.close()
}
