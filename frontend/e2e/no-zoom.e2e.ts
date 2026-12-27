/**
 * iPhone Safari zooms in on any text box under 16px and on a double tap. On a phone every box is at least 16px, larger
 * ones keep their size, a double tap does not zoom, pinching still can, and no page scrolls sideways. Stand-in API.
 *
 *   In frontend/ (a built copy: the dev server is too slow for this many pages):
 *   VITE_KLYRO_API=http://klyro.test npx vite build --outDir /tmp/klyro-nozoom
 *   npx vite preview --outDir /tmp/klyro-nozoom --port 5198     (another terminal)
 *   WEB=http://localhost:5198 npx tsx e2e/no-zoom.e2e.ts     (ONLY=phone or ONLY=computer for one half)
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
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

const PAGES = ['/app', ...['send', 'receive', 'add', 'swap', 'activity', 'buy', 'cash-out', 'bills', 'contacts', 'invite', 'rates', 'market', 'statement', 'controls', 'settings', 'support', 'security', 'guardian', 'pay', 'requests', 'split', 'payday', 'recurring', 'portfolio', 'gno', 'solana', 'cross-chain', 'id'].map((p) => `/app/${p}`), '/developers/apply', '/recover-wallet']

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const phone of process.env.ONLY ? [process.env.ONLY === 'phone'] : [true, false]) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: phone ? { width: 375, height: 740 } : { width: 1366, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block' })
    // Only this app and the stand-in API: anything outside would make the check wait on the internet.
    await ctx.route((u) => u.origin !== WEB && u.origin !== 'http://klyro.test', (r) => r.abort())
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
    let boxes = 0
    let small = 0
    // Two tabs share the list: more than that only slows a small machine down. A computer keeps its own sizes, so a few pages do.
    const left = phone ? [...PAGES] : ['/app/swap', '/app/contacts', '/app/rates', '/app/requests', '/app/split']
    const tab = async () => {
      const page = await ctx.newPage()
      page.on('pageerror', (e) => console.log('[pageerror]', e.message))
      for (let path = left.shift(); path; path = left.shift()) {
        await page.goto(path, { waitUntil: 'domcontentloaded' })
        // Settled: the same boxes, on a page with words on it, three looks in a row.
        for (let same = 0, was = '', n = 0; same < 3 && n < 30; n++) {
          await page.waitForTimeout(300)
          const now = await page.evaluate(() => `${document.querySelectorAll('input, textarea, select').length} ${document.body.innerText.length}`)
          same = now === was && !now.endsWith(' 0') ? same + 1 : 0
          was = now
        }
        const r = await page.evaluate(() => ({
          sizes: [...document.querySelectorAll('input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=hidden]), textarea, select')].map((e) => ({ px: parseFloat(getComputedStyle(e).fontSize), what: e.getAttribute('aria-label') ?? e.getAttribute('placeholder') ?? e.className })),
          touch: getComputedStyle(document.documentElement).touchAction,
          viewport: document.querySelector('meta[name=viewport]')?.getAttribute('content') ?? '',
          over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }))
        const under = r.sizes.filter((s) => s.px < 16)
        boxes += r.sizes.length
        small += under.length
        assert.equal(r.touch, 'manipulation')
        assert.doesNotMatch(r.viewport, /user-scalable|maximum-scale/, 'pinching must stay possible')
        if (phone) {
          assert.deepEqual(under, [], `${path}: boxes under 16px`)
          assert.ok(r.over <= 0, `${path} scrolls sideways by ${r.over}px`)
        }
        if (phone && r.sizes.length) console.log(path, r.sizes.map((s) => s.px).join(' '))
      }
    }
    await Promise.all([tab(), tab()])
    console.log(`${phone ? 'phone' : 'computer'}: ${boxes} boxes, ${small} under 16px`)
    assert.ok(boxes > 5, 'pages with boxes must have opened')
    if (!phone) assert.ok(small > 0, 'a computer keeps the smaller text')
    await ctx.close()
  }
} finally {
  await browser.close()
}
