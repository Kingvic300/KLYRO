/**
 * My Mix: choose a split, see the steps, open one in Swap filled in; and Home's note. Phone and computer size. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/my-mix.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-my-mix-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const MINE = `0x${'1'.repeat(40)}`
/** Base stops answering when set: no plan may be made then. */
let baseDown = false
const source = (assetId: string, chain: string, chainName: string, symbol: string, decimals: number) => ({ assetId, chain, chainName, symbol, decimals })
const COINS = [source('eth', 'base', 'Base', 'ETH', 18), source('usdc', 'base', 'Base', 'USDC', 6), source('btc', 'btc', 'Bitcoin', 'BTC', 8)]

function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  // 400 dollars here, 0.15 ETH (600) on Base.
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '400', XLM: '0' }, wasmHash: null }
  if (path === '/v1/evm/wallet/config') return { enabled: true, networks: [{ id: 'base', name: 'Base', chainId: 8453, native: 'ETH', usdc: MINE, explorer: 'https://basescan.org' }] }
  if (path.endsWith('/evm')) return { address: MINE, networks: [baseDown ? { id: 'base', name: 'Base', balances: {}, error: 'down' } : { id: 'base', name: 'Base', deployed: true, recovery: null, balances: { USDC: '0', ETH: '0.15' } }] }
  if (path.endsWith('/btc')) return { enabled: true, address: 'bc1qtest', sats: 0, pendingSats: 0 }
  if (path === '/v1/sui/config') return { enabled: false }
  if (path === '/v1/stellar/receive/options') return { available: true, sources: COINS }
  if (path === '/v1/stellar/bridge/options') return { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], destinations: COINS }
  if (path.endsWith('/bridge') || path.endsWith('/receive') || path.endsWith('/onramp') || path.endsWith('/cross-chain') || path.endsWith('/evm/burns')) return { items: [] }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/prices') return { stellar: { usd: 0.2 }, 'usd-coin': { usd: 1 }, bitcoin: { usd: 100_000 }, ethereum: { usd: 4000 } }
  if (path === '/v1/market/ngn') return { rate: 1400, source: 'test' }
  if (process.env.DEBUG) console.log('[no answer]', path)
  return null
}

type Shot = (name: string) => Promise<void>
const browser = await chromium.launch({ executablePath: CHROME, headless: true })
async function visit(size: string, width: number, height: number, run: (page: Page, shot: Shot) => Promise<void>) {
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block' })
  await ctx.route('http://klyro.test/**', (r) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const json = answer(new URL(r.request().url()).pathname)
    return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
  })
  await ctx.addInitScript(([wallet, size]) => {
    sessionStorage.setItem('klyro.session', '1')
    if (size === 'unread') localStorage.setItem(`klyro.mix.${wallet}`, '{"ETH":10}')
    localStorage.setItem('klyro.tour.done', '1')
    localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
    localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
  }, [WALLET, size] as const)
  const page = await ctx.newPage()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  const shot = async (name: string) => {
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(SHOTS, `${name}-${size}.png`), fullPage: true })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: wider than the screen`)
  }
  await run(page, shot)
  console.log('ok  ', size)
  await ctx.close()
}

async function whole(page: Page, shot: Shot) {
  await page.goto('/app/mix')
  await page.getByRole('radio', { name: /Mostly dollars/ }).click().catch(async (e) => (await shot('choose-failed'), Promise.reject(e)))
  await page.getByText('70%').waitFor()
  await page.getByRole('button', { name: 'More Bitcoin' }).click()
  await page.getByRole('button', { name: 'Less Bitcoin' }).click()
  assert.equal(await page.getByRole('button', { name: 'More Injective' }).count(), 0, 'only coins this server can buy')
  await shot('choose')
  await page.getByRole('button', { name: 'Save my mix' }).click()

  // 60% in ETH, 10% wanted: sell 500 dollars of it, then buy 200 of Bitcoin.
  await page.getByText('Swap Ether to dollars').waitFor().catch(async (e) => (await shot('plan-failed'), Promise.reject(e)))
  await page.getByText('Swap dollars to Bitcoin').waitFor()
  await shot('plan')
  const links = await page.getByRole('link', { name: 'Open swap' }).evaluateAll((l) => l.map((a) => a.getAttribute('href')))
  assert.deepEqual(links, ['/app/swap?from=ETH&on=base&amount=0.125', '/app/swap?from=USDC&to=BTC&on=btc&amount=200'])

  await page.getByRole('link', { name: 'Open swap' }).first().click()
  await page.waitForFunction(() => [...document.querySelectorAll('input')].some((i) => i.value === '0.125')).catch(async (e) => (await shot('sell-failed'), Promise.reject(e)))
  await shot('sell')
  // Every digit can be read, however long the number is.
  for (const n of ['0.1', '0.125', '0.01234567']) {
    await page.locator('input[data-amount]').fill(n)
    assert.ok(await page.locator('input[data-amount]').evaluate((i) => i.scrollWidth <= i.clientWidth), `${n} is cut off`)
  }
  await page.goto('/app/swap?from=USDC&to=BTC&on=btc&amount=200')
  await page.waitForFunction(() => [...document.querySelectorAll('input')].some((i) => i.value === '200') && /BTC/.test(document.body.innerText)).catch(async (e) => (await shot('buy-failed'), Promise.reject(e)))
  await shot('buy')

  await page.goto('/app')
  await page.getByText('Ether is 60% of your money. You chose 10%.').waitFor().catch(async (e) => (await shot('home-failed'), Promise.reject(e)))
  await shot('home')
  await page.getByRole('link', { name: 'See how to fix it' }).click()
  await page.getByText('Swap Ether to dollars').waitFor()
}

try {
  await Promise.all([visit('phone', 360, 780, whole), visit('computer', 1366, 800, whole)])
  baseDown = true
  await visit('unread', 360, 780, async (page) => {
    await page.goto('/app/mix')
    await page.getByText('Could not read your money on Base.').waitFor()
    assert.equal(await page.getByRole('link', { name: 'Open swap' }).count(), 0, 'no plan on part of the money')
  })
} finally {
  await browser.close()
}
