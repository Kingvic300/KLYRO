/**
 * Home on a computer: it fits the window without scrolling when there is room, by listing fewer recent payments, and
 * still scrolls (hiding nothing) on a window too short for it. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/home-fit.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-home-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const DAY = 86_400_000
const now = Date.now()
const series = (from: number, to: number) => Array.from({ length: 8 }, (_, i) => [now - (7 - i) * DAY, from + ((to - from) * i) / 7])
const items = Array.from({ length: 12 }, (_, i) => ({
  id: `t${i}`, kind: 'transfer', title: `Sent ${i + 1} USDC`, tx: `tx${i}`, status: 'confirmed', at: new Date(now - (i + 1) * 1.3 * DAY).toISOString(), explorer: null,
  detail: { action: { type: 'transfer', asset: 'USDC', to: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H', amount: String(i + 1) } },
}))
function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '2', XLM: '30', SUI: '0.8', ETH: '0.001', MON: '200' }, wasmHash: null }
  if (path.endsWith('/timeline')) return { items }
  if (path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/prices') return Object.fromEntries(['stellar', 'usd-coin', 'sui', 'ethereum', 'monad'].map((id) => [id, { usd: 1, usd_24h_change: 2.5 }]))
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  if (path === '/v1/market/ngn/history') return { prices: series(1390, 1393) }
  if (path.startsWith('/v1/market/history/')) return { prices: series(0.9, 1) }
  if (path === '/v1/market/gainers') return { data: ['STRK', 'ZEC', 'TRAC'].map((s) => ({ id: s, symbol: s, name: s, image: null, price: '1', change24h: 12 })) }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const [w, h, fits] of [[1920, 1080, true], [1920, 960, true], [1536, 960, true], [1366, 650, false]] as const) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: w, height: h }, reducedMotion: 'reduce', serviceWorkers: 'block' })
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
    await page.goto('/app')
    await page.getByText('Top movers today').waitFor({ timeout: 15_000 })
    await page.waitForTimeout(2_000)
    const at = () => page.evaluate(() => ({ over: document.documentElement.scrollHeight - innerHeight, rows: [...document.querySelectorAll('main section p')].find((p) => p.textContent === 'Recent')?.parentElement?.parentElement?.innerText ?? '' }))
    const a = await at()
    await page.screenshot({ path: join(SHOTS, `home-${w}x${h}.png`) })
    await page.waitForTimeout(600)
    assert.deepEqual(await at(), a, 'the list must settle')
    const n = (a.rows.match(/, Sent/g) ?? []).length
    console.log(`${w}x${h}: scrolls by ${a.over}px, ${n} recent`)
    assert.ok(n >= 1, 'at least one recent payment')
    assert.equal(a.over <= 0, fits, `${w}x${h}`)
    await ctx.close()
  }
} finally {
  await browser.close()
}
