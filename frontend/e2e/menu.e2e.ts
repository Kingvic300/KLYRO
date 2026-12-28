/**
 * The phone menu: every page not in the tab bar can be reached from it, nothing runs off the side of the smallest phone, and it closes.
 * Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/menu.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-menu-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const PLACES = ['Receive', 'Cash out', 'Buy', 'Swap', 'Bills', 'Payday', 'Klyro ID', 'Recipients', 'Automations', 'Security', 'Settings', 'Explore the market', 'Dollar rate', 'Developers', 'Invite friends', 'Lock']
function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '2', XLM: '30' }, wasmHash: null }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/ngn') return { rate: 1473, source: 'test' }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const [w, h, theme] of [[390, 844, 'dark'], [390, 844, 'light'], [320, 568, 'dark']] as const) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: w, height: h }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' })
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const json = answer(new URL(r.request().url()).pathname)
      return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
    })
    await ctx.addInitScript(([wallet, look]) => {
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem('klyro.theme', look)
      localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    }, [WALLET, theme] as const)
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.goto('/app')
    const open = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Menu' })
    await open.click({ timeout: 20_000 })
    const menu = page.getByRole('dialog', { name: 'Menu' })
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(SHOTS, `menu-${w}-${theme}.png`) })
    for (const name of PLACES) {
      const b = await menu.getByRole('button', { name: name === 'Receive' || name === 'Cash out' ? new RegExp(`^${name}`) : name, exact: true }).boundingBox()
      assert.ok(b && b.x >= 0 && b.x + b.width <= w, `${name} is on the screen at ${w}px`)
    }
    assert.ok((await menu.evaluate((e) => e.scrollWidth - e.clientWidth)) <= 0, 'nothing scrolls sideways')
    await menu.getByRole('button', { name: 'Close' }).click()
    await menu.waitFor({ state: 'detached' })
    await open.click()
    await menu.getByRole('button', { name: 'Settings' }).click()
    await page.waitForURL('**/app/settings')
    await menu.waitFor({ state: 'detached' })
    console.log(`✔ ${w}px ${theme}`)
    await ctx.close()
  }
} finally {
  await browser.close()
}
