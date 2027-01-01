/**
 * Sending USDC on Ethereum, where the person pays the network's fee in ETH: with none, the review says so and offers a top-up from their
 * Klyro balance, which may only go to their own address; with some, it shows the most the fee can be and can be confirmed. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/top-up-gas.e2e.ts [folder for screenshots]     (ONLY=phone or ONLY=computer for one half)
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-gas-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const TO = '0x2bfa97B33A84811ae79Afad9cE8F8920C7d32635'
const MINE = '0x1111111111111111111111111111111111111111'
let eth = '0'
let usdc = '20'
/** Where the quote says the coin goes: another address is what a bad server would answer. */
let quotedTo = MINE
let quoted: Record<string, unknown> | null = null

const review = () => {

  const short = Number(eth) < 0.0004
  const fee = { amount: '0.0004', asset: 'ETH', usd: 0.65 }
  return { id: short ? null : 'p1', challenge: short ? null : '0x00', op: short ? undefined : {}, blocked: short, preview: { title: 'Send 10 USDC', summary: '', fee, gas: { max: '0.0004', credit: '0', ...(short ? { short: '0.0004', shortUsd: 0.65 } : {}) }, risks: short ? [{ level: 'block', code: 'gas', title: 'Not enough ETH for the network fee', explain: 'Ethereum charges its fee in ETH, up to 0.0004 ETH (about $0.65). You are about 0.0004 ETH short. Top it up, then send.' }] : [] } }
}
function answer(path: string, body: Record<string, unknown> | null): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [], paymaster: 'GCPXPAYMASTER' }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: usdc, XLM: '3' }, wasmHash: null }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/prices') return Object.fromEntries(['stellar', 'usd-coin', 'ethereum'].map((id) => [id, { usd: id === 'ethereum' ? 1600 : 1, usd_24h_change: 0 }]))
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  if (path === '/v1/evm/wallet/config') return { enabled: true, networks: [{ id: 'ethereum', name: 'Ethereum', chainId: 1, native: 'ETH', usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', explorer: 'https://x.test', userGas: true, toStellar: false, toNative: false }] }
  if (path === `/v1/stellar/accounts/${WALLET}/evm`) return { address: MINE, networks: [{ id: 'ethereum', name: 'Ethereum', balances: { USDC: '50', ETH: eth } }] }
  if (path === '/v1/cross-chain/routes') return { routes: [] }
  if (path === '/v1/stellar/bridge/options') return { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], evmOrigins: [], destinations: [{ assetId: 'e', chain: 'eth', chainName: 'Ethereum', symbol: 'ETH', decimals: 18 }, { assetId: 'u', chain: 'eth', chainName: 'Ethereum', symbol: 'USDC', decimals: 6 }] }
  if (path === `/v1/stellar/accounts/${WALLET}/bridge` && body?.dry) return { preview: { amountOut: '0.0018', minOut: '0.00178', symbol: 'ETH', timeEstimateSecs: 34 } }
  if (path === `/v1/stellar/accounts/${WALLET}/bridge` && body) {
    quoted = body
    return { order: { id: 'brg_1', asset: 'USDC', amount: '3', to: { chain: 'eth', chainName: 'Ethereum', symbol: 'ETH', recipient: quotedTo }, expectedOut: '0.0018', minOut: '0.00178', klyroFee: null, status: 'awaiting_deposit', depositTx: null, destTx: null }, timeEstimateSecs: 34, klyroFee: null, requestId: 'r', action: { type: 'transfer', asset: 'USDC', to: 'GCPXPAYMASTER', amount: '3' } }
  }
  if (path === '/v1/evm/wallet/prepare') return review()
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const phone of process.env.ONLY ? [process.env.ONLY === 'phone'] : [true, false]) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', serviceWorkers: 'block' })
    const asked: string[] = []
    await ctx.route((u) => u.protocol.startsWith('http') && u.origin !== new URL(WEB).origin, (r) => r.abort())
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const path = new URL(r.request().url()).pathname
      asked.push(path)
      const json = answer(path, r.request().postData() ? (r.request().postDataJSON() as Record<string, unknown>) : null)
      return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
    })
    await ctx.addInitScript((wallet) => {
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
      localStorage.setItem('klyro.v1', JSON.stringify({ amountUnit: 'asset', account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    }, WALLET)
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `${n}-${phone ? 'phone' : 'computer'}.png`), fullPage: true })
    const toReview = async (amount: string) => {
      await page.goto(`/app/pay?to=${TO}`)
      await page.getByText('USDC on Ethereum', { exact: true }).first().waitFor({ timeout: 15_000 })
      await page.getByLabel('Amount').fill(amount)
      await page.getByRole('button', { name: /^Send ₦/ }).click()
      const yes = page.getByRole('button', { name: /^(yes|send|continue)/i })
      const fee = page.getByText(/Network fee: up to 0.0004 ETH/)
      await Promise.race([yes.first().waitFor(), fee.waitFor()])
      if (!(await fee.count())) await yes.first().click()
      await fee.waitFor({ timeout: 8_000 })
    }

    // No ETH: blocked, with a way out.
    eth = '0'
    usdc = '20'
    quotedTo = MINE
    quoted = null
    // All of the USDC can go: the fee does not come out of it.
    await toReview('50')
    assert.ok(await page.getByRole('button', { name: 'Blocked' }).isDisabled())
    await page.getByText('Top up ETH from your Klyro balance').waitFor()
    await page.getByText(/3 USDC becomes about 0.0018 ETH/).waitFor()
    await shot('no-eth')
    await page.getByRole('button', { name: 'Top up ETH', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[role=dialog]'))
    assert.deepEqual(quoted, { asset: 'USDC', amount: '3', destAsset: 'e', recipient: MINE })
    await shot('top-up-review')

    // A quote that pays someone else is stopped before anything is signed.
    await toReview('10')
    quotedTo = TO
    await page.getByText(/3 USDC becomes about/).waitFor()
    await page.getByRole('button', { name: 'Top up ETH', exact: true }).click()
    await page.getByText(/does not match this top-up/).waitFor()
    assert.ok(!asked.some((p) => p.endsWith('/deposit')))

    // Not enough dollars to top up with.
    usdc = '1'
    await toReview('10')
    await page.getByText(/You have 1 USDC in your Klyro balance/).waitFor()
    assert.ok(await page.getByRole('button', { name: 'Top up ETH', exact: true }).isDisabled())
    await shot('no-dollars')

    // With ETH there: the most the fee can be, and Confirm.
    eth = '0.002'

    await toReview('10')
    assert.ok(await page.getByRole('button', { name: 'Confirm', exact: true }).isEnabled())
    assert.equal(await page.getByText('Top up ETH from your Klyro balance').count(), 0)
    await shot('with-eth')
    await page.goto('/app/receive?net=evm:ethereum:usdc')
    await page.getByText(/Ethereum charges its own fee in ETH/).waitFor()
    await shot('receive')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing wider than the screen')
    console.log(phone ? 'phone ok' : 'computer ok')
    await ctx.close()
  }
} finally {
  await browser.close()
}
