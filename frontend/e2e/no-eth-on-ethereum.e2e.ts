/**
 * ETH on Ethereum is offered nowhere: not in Send, Swap, Receive or Buy. Home says which network the ETH held is on.
 * Phone and computer size. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/no-eth-on-ethereum.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-no-eth-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const MINE = `0x${'1'.repeat(40)}`
const source = (assetId: string, chain: string, chainName: string, symbol: string, decimals: number) => ({ assetId, chain, chainName, symbol, decimals })
const COINS = [source('eth-eth', 'eth', 'Ethereum', 'ETH', 18), source('eth-usdc', 'eth', 'Ethereum', 'USDC', 6), source('arb-eth', 'arb', 'Arbitrum', 'ETH', 18), source('eth', 'base', 'Base', 'ETH', 18), source('usdc', 'base', 'Base', 'USDC', 6), source('btc', 'btc', 'Bitcoin', 'BTC', 8)]

function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  // 400 dollars here, 0.15 ETH (600) on Base.
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '400', XLM: '0' }, wasmHash: null }
  if (path === '/v1/evm/wallet/config') return { enabled: true, networks: [{ id: 'base', name: 'Base', chainId: 8453, native: 'ETH', usdc: MINE, explorer: 'https://basescan.org' }] }
  if (path.endsWith('/evm')) return { address: MINE, networks: [{ id: 'base', name: 'Base', deployed: true, recovery: null, balances: { USDC: '0', ETH: '0.15' } }] }
  if (path.endsWith('/btc')) return { enabled: true, address: 'bc1qtest', sats: 0, pendingSats: 0 }
  if (path === '/v1/me/accounts') return { accounts: [{ chain: 'evm', network: 'mainnet', address: MINE }] }
  if (path === '/v1/market/balances') return { holdings: [{ symbol: 'ETH', amount: 0.15, coingeckoId: 'ethereum' }], unavailable: [] }
  if (path === '/v1/stellar/onramp/options') return { enabled: true, rate: 1400, feeBps: 0, minNgn: 1000, maxNgn: 1e6, verified: true }
  if (path === '/v1/sui/config') return { enabled: false }
  if (path === '/v1/stellar/receive/options') return { available: true, sources: COINS }
  if (path.endsWith('/buy/options')) return { enabled: true, minNgn: 1000, maxNgn: 1e6, destinations: COINS.filter((c) => c.chain === 'base' || c.chain === 'btc').map((c) => ({ ...c, recipient: MINE })) }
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
  await ctx.addInitScript(([wallet]) => {
    sessionStorage.setItem('klyro.session', '1')
    localStorage.setItem('klyro.tour.done', '1')
    localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
    localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
  }, [WALLET] as const)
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

/** Every coin and network a list offers, as text. */
async function lists(page: Page, shot: Shot) {
  await page.goto('/app')
  await page.getByText('On Base', { exact: true }).waitFor().catch(async (e) => (await shot('home-failed'), Promise.reject(e)))
  await shot('home')

  // Each list keeps USDC on Ethereum and ETH on Base, and has no ETH on Ethereum.
  const name = (l: { symbol: string; chain: string }[]) => l.map((x) => `${x.symbol}:${x.chain}`)
  const got = await page.evaluate(async () => {
    const m = await import(/* @vite-ignore */ '/src/lib/stellar.ts' as string)
    const wallet = JSON.parse(localStorage.getItem('klyro.stellarToken')!).address
    return { send: (await m.bridge.options()).destinations, receive: (await m.receiveCrypto.options()).sources, buy: (await m.buy.options(wallet)).destinations }
  })
  const left = ['USDC:eth', 'ETH:arb', 'ETH:base', 'USDC:base', 'BTC:btc']
  assert.deepEqual({ send: name(got.send), receive: name(got.receive), buy: name(got.buy) }, { send: left, receive: left, buy: ['USDC:base', 'BTC:btc'] })

  await page.goto('/app/swap?from=USDC&to=ETH&on=base&amount=20')
  await page.waitForFunction(() => /ETH/.test(document.body.innerText) && [...document.querySelectorAll('input')].some((i) => i.value === '20')).catch(async (e) => (await shot('swap-failed'), Promise.reject(e)))
  await shot('swap')

  await page.goto('/app/receive')
  await page.getByText('USDC').first().waitFor()
  await shot('receive')
  await page.goto('/app/buy')
  await page.waitForTimeout(2500)
  await shot('buy')
}

try {
  await Promise.all([visit('phone', 360, 780, lists), visit('computer', 1366, 800, lists)])
} finally {
  await browser.close()
}
