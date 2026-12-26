/**
 * Send to an 0x address when the money is on Monad: Monad and its MON are picked, it is reviewed as a send on Monad itself
 * (no bridge), and the wallet's own address is refused. Also a swap that is approved once, to its end. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/send-from-monad.e2e.ts [folder for screenshots]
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
const TO = '0x2bfa97B33A84811ae79Afad9cE8F8920C7d32635'
const MINE = '0x1111111111111111111111111111111111111111'
let prepared: Record<string, unknown> | null = null
let bridged = 0
let swap = 'swapping'
const net = (id: string, name: string, native: string, chainId: number) => ({ id, name, chainId, native, usdc: MINE, explorer: 'https://x.test', toStellar: false, toNative: true })
const transfer = () => ({ id: 'xc_test', from: 'stellar', to: 'monad', toName: 'Monad', recipient: MINE, amount: '10', fee: '0.11', networkFee: '0.01', status: swap === 'swapped' ? 'completed' : swap === 'returned' ? 'refunded' : 'attested', stages: { paid: 'a', burned: 'b', attested: true, minted: 'c' }, received: '10', refund: swap === 'returned' ? { amount: '10.11', tx: 'r' } : null, error: null, swap: { asset: 'MON', minOut: '1110', out: swap === 'swapped' ? '1122.4' : null, state: swap, explorer: swap === 'swapped' ? 'https://x.test/tx' : null }, explorer: { burn: null, mint: null }, deadline: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '20', XLM: '30' }, wasmHash: null }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/prices') return Object.fromEntries(['stellar', 'usd-coin', 'sui', 'monad', 'ethereum'].map((id) => [id, { usd: id === 'monad' ? 0.009 : 1, usd_24h_change: 0 }]))
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  if (path === '/v1/evm/wallet/config') return { enabled: true, networks: [net('base', 'Base', 'ETH', 8453), net('monad', 'Monad', 'MON', 143)] }
  if (path === `/v1/stellar/accounts/${WALLET}/evm`) return { address: MINE, networks: [{ id: 'base', name: 'Base', balances: { USDC: '0', ETH: '0' } }, { id: 'monad', name: 'Monad', balances: { USDC: '0.4', MON: '500' } }] }
  if (path === '/v1/cross-chain/routes') return { routes: [{ from: 'stellar', to: 'base', token: 'USDC', protocol: 'cctp', nativeUsdc: true, available: true, reason: null, fees: { klyroBps: 10, flatUsdc: 0.09, protocol: '0', network: '' }, limits: { minUsdc: 1, maxUsdc: 10000 }, etaSecs: null, etaNote: null, notes: [] }] }
  if (path === '/v1/cross-chain/fee') return { to: 'base', networkFee: '0.01', feeBps: 10 }
  if (path === '/v1/stellar/bridge/options') return { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], evmOrigins: [{ chain: 'monad', assets: ['USDC', 'MON'] }], destinations: [{ assetId: 'm', chain: 'monad', chainName: 'Monad', symbol: 'MON', decimals: 18 }, { assetId: 'u', chain: 'monad', chainName: 'Monad', symbol: 'USDC', decimals: 6 }, { assetId: 'b', chain: 'base', chainName: 'Base', symbol: 'USDC', decimals: 6 }] }
  if (path === `/v1/stellar/accounts/${WALLET}/bridge`) return (bridged++, { items: [] })
  if (path === '/v1/evm/wallet/prepare') return { id: 'p1', challenge: '0x00', op: {}, blocked: false, preview: { title: 'Send 25 MON', summary: '', risks: [], fee: { amount: '0.1', asset: 'MON', usd: 0.001 } } }
  if (path === `/v1/stellar/accounts/${WALLET}/cross-chain/xc_test`) return { transfer: transfer() }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const phone of [true, false]) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', serviceWorkers: 'block' })
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const path = new URL(r.request().url()).pathname
      if (path === '/v1/evm/wallet/prepare') prepared = r.request().postDataJSON() as Record<string, unknown>
      const json = answer(path)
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
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `${n}-${phone ? 'phone' : 'computer'}.png`), fullPage: true })
    prepared = null
    await page.goto(`/app/pay?to=${TO}`)
    await page.getByText('Send on Monad', { exact: true }).waitFor({ timeout: 15_000 })
    const mon = page.getByRole('button', { name: /MON\s*Monad, 500/ })
    assert.equal(await mon.getAttribute('aria-pressed'), 'true', 'the coin held there is what pays')
    await page.getByLabel('Amount').fill('25')
    await shot('monad-form')
    bridged = 0
    await page.getByRole('button', { name: 'Send 25 MON' }).click()
    const yes = page.getByRole('button', { name: /^(yes|send|continue)/i })
    await Promise.race([yes.first().waitFor(), page.getByText('Network fee: 0.1 MON').waitFor()])
    if (!(await page.getByText('Network fee: 0.1 MON').count())) await yes.first().click()
    await page.getByText('Network fee: 0.1 MON').waitFor({ timeout: 8_000 })
    assert.deepEqual({ ...prepared, publicKey: 0 }, { wallet: WALLET, publicKey: 0, network: 'monad', to: TO, asset: 'native', amount: '25' })
    assert.equal(bridged, 0, 'no bridge on the same network')
    await shot('monad-review')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.goto(`/app/pay?to=${MINE}`)
    await page.getByText(/This is your own Monad wallet/).waitFor()
    for (const [state, text] of [['swapping', 'Swapping to MON'], ['coming_back', 'Everything you paid is coming back'], ['returned', '10.11 USDC is back in your balance'], ['swapped', '1,122.4 MON is in your Monad wallet']] as const) {
      swap = state
      await page.goto('/app/swap?follow=xc_test')
      await page.getByText(text).first().waitFor({ timeout: 10_000 })
      await shot(`swap-${state}`)
    }
    console.log(phone ? 'phone ok' : 'computer ok')
    await ctx.close()
  }
} finally {
  await browser.close()
}
