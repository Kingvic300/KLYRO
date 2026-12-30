/**
 * Send picks the dollars that pay, in a real browser with a stand-in API: money already on that network first, then the cheapest balance
 * that covers it, and one line when no single network holds enough. A Stellar address is paid from Base when Stellar is short.
 * On a phone, dollars on Solana can be the ones; a computer, which can't sign there, is never sent to them.
 * Nothing real is sent: it stops at the review.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/pick-source.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-pick-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const FRIEND = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
const TO = '0x2bfa97B33A84811ae79Afad9cE8F8920C7d32635'
const MINE = '0x1111111111111111111111111111111111111111'
const DEPOSIT = `0x${'4'.repeat(40)}`
type Body = Record<string, unknown> | null
const net = (id: string, name: string, native: string, chainId: number) => ({ id, name, chainId, native, usdc: MINE, explorer: 'https://x.test', toStellar: false, toNative: true })
const usdc = (chain: string, chainName: string) => ({ assetId: `${chain}-usdc`, chain, chainName, symbol: 'USDC', decimals: 6 })
const order = (b: NonNullable<Body>) => ({ id: 'bin_1', from: { chain: 'base', chainName: 'Base', symbol: 'USDC' }, amount: b.amount, deposit: { address: DEPOSIT, memo: null }, refundTo: MINE, payTo: FRIEND, paidBack: false, netUsdc: '39.8', minNetUsdc: '39.7', expectedUsdc: '39.9', minUsdc: '39.8', klyroFeeBps: 30, klyroFlatUsdc: '0', status: 'awaiting_deposit', credited: null, creditTx: null })
let previews: string[] = []
let prepared: Body = null
let onStellar = '30'
/** USDC on Solana, and the SOL for its fee. */
let onSolana = { usdc: '0', sol: '0' }
const SOL_MINE = '9B5XszUGdMaxCZ7uSQhPzdks5ZQSmWxrmzCSvtJ6Ns6g'
const SOL_DEPOSIT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
function answer(path: string, body: Body): unknown {
  if (path === '/v1/stellar/receive/options') return { available: true, sources: [usdc('base', 'Base'), usdc('monad', 'Monad')] }
  if (path === `/v1/stellar/accounts/${WALLET}/receive` && body) return body.dry ? { price: { netUsdc: '39.8', minNetUsdc: '39.7' } } : { order: order(body), timeEstimateSecs: 30, firstTime: false }
  if (path === `/v1/stellar/accounts/${WALLET}/bridge` && body?.dry) {
    previews.push(String(body.from))
    const out = Number(body.amount) * (body.from === 'monad' ? 0.999 : 0.98)
    return { preview: { amountOut: out.toFixed(4), minOut: out.toFixed(4), symbol: 'USDC', timeEstimateSecs: 30 } }
  }
  if (path === `/v1/stellar/accounts/${WALLET}/sol`) return { enabled: true, address: SOL_MINE, balanceKnown: true, usdt: '0', ...onSolana }
  if (path === `/v1/stellar/accounts/${WALLET}/sol/send-info`) return { address: SOL_MINE, lamports: onSolana.sol, usdc: onSolana.usdc, usdt: '0', blockhash: '14X9gUsKsAhkSGAugfANMeuJzEKFUofCBUGqLBr7EzhP', lastValidBlockHeight: 100, rent: { account: 329_600, token: 754_475 }, to: { address: SOL_DEPOSIT, exists: false, plain: true, usdcAccount: false, usdtAccount: false }, klyroFee: null }
  if (path === `/v1/stellar/accounts/${WALLET}/bridge` && body) return { order: { id: 'brg_1', to: { chainName: 'Arbitrum', symbol: 'USDC' }, expectedOut: '69.9', minOut: '69.8' }, klyroFee: null, pay: { chain: body.from, from: SOL_MINE, to: SOL_DEPOSIT, asset: body.asset, amount: body.amount } }
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: onStellar, XLM: onStellar === '0' ? '0' : '3' }, wasmHash: null }
  if (path === '/v1/market/prices') return Object.fromEntries(['stellar', 'usd-coin', 'tether', 'sui', 'monad', 'ethereum'].map((id) => [id, { usd: id === 'usd-coin' || id === 'tether' ? 1 : 0.01, usd_24h_change: 0 }]))
  if (path === '/v1/market/ngn') return { rate: 1500, source: 'test' }
  if (path === '/v1/evm/wallet/config') return { enabled: true, networks: [net('base', 'Base', 'ETH', 8453), net('monad', 'Monad', 'MON', 143)] }
  if (path === `/v1/stellar/accounts/${WALLET}/evm`) return { address: MINE, networks: [{ id: 'base', name: 'Base', balances: { USDC: '50', ETH: '0' } }, { id: 'monad', name: 'Monad', balances: { USDC: '25', MON: '0' } }] }
  if (path === '/v1/cross-chain/routes') return { routes: ['base', 'monad', 'arbitrum'].map((to) => ({ from: 'stellar', to, token: 'USDC', protocol: 'cctp', nativeUsdc: true, available: true, reason: null, fees: { klyroBps: 10, flatUsdc: 0.09, protocol: '0', network: '' }, limits: { minUsdc: 1, maxUsdc: 10000 }, etaSecs: null, etaNote: null, notes: [] })) }
  if (path === '/v1/cross-chain/fee') return { to: 'arbitrum', networkFee: '0.05', feeBps: 10 }
  if (path === '/v1/stellar/bridge/options') return { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], evmOrigins: [{ chain: 'sol', assets: ['USDC', 'USDT', 'SOL'] }, { chain: 'base', assets: ['USDC'] }, { chain: 'monad', assets: ['USDC'] }], destinations: [usdc('base', 'Base'), usdc('monad', 'Monad'), usdc('arb', 'Arbitrum')] }
  if (path === '/v1/evm/wallet/prepare') return { id: 'p1', challenge: '0x00', op: {}, blocked: false, preview: { title: 'Send', summary: '', risks: [], fee: { amount: '0.02', asset: 'USDC', usd: 0.02 } } }
  if (/\/(timeline|incoming|sends|bridge)$/.test(path)) return { items: [] }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
async function run(kind: string, viewport: { width: number; height: number }) {
  const phone = kind === 'phone'
  const ctx = await browser.newContext({ baseURL: WEB, viewport, ...(phone ? { isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' } : {}), reducedMotion: 'reduce', serviceWorkers: 'block' })
  await ctx.route((u) => u.protocol.startsWith('http') && u.origin !== new URL(WEB).origin, (r) => r.abort())
  await ctx.route('http://klyro.test/**', (r) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const path = new URL(r.request().url()).pathname
    const body = r.request().postData() ? (r.request().postDataJSON() as Body) : null
    if (path === '/v1/evm/wallet/prepare') prepared = body
    const json = answer(path, body)
    return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
  })
  await ctx.addInitScript((wallet) => {
    sessionStorage.setItem('klyro.session', '1')
    sessionStorage.setItem('klyro.reloaded', String(Date.now()))
    localStorage.setItem('klyro.tour.done', '1')
    localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
    const key = '11111111111111111111111111111111'
    localStorage.setItem('klyro.v1', JSON.stringify({ amountUnit: 'asset', account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: key, bump: 255, vault: key, createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
  }, WALLET)
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  const shot = async (n: string) => {
    assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), `${n}: wider than the screen`)
    await page.screenshot({ path: join(SHOTS, `${kind}-${n}.png`), fullPage: true })
  }
  const from = (what: string) => page.getByText(what, { exact: true }).waitFor()
  const amount = page.getByLabel('Amount')
  try {
    // Already on Base: straight there, no price asked.
    await page.goto(`/app/pay?to=${TO}&chain=base`)
    await from('USDC on Base')
    previews = []
    await amount.fill('40')
    await page.getByText('Already on Base, so it goes straight there').waitFor()
    await shot('straight')
    assert.deepEqual(previews, [], 'nothing to compare')
    // Arbitrum holds none: 20 can come from three places, and Monad delivers most.
    await page.goto(`/app/pay?to=${TO}&chain=arbitrum`)
    await amount.fill('20')
    await page.getByText('Cheapest of 3 ways to pay this').waitFor()
    await from('USDC on Monad')
    assert.deepEqual([...new Set(previews)].sort(), ['base', 'monad'])
    await shot('cheapest')
    // 28 is more than Monad holds: Stellar by Circle beats Base.
    await amount.fill('28')
    await page.getByText('Cheapest of 2 ways to pay this').waitFor()
    await from('USDC on Stellar')
    // 45: only Base.
    await amount.fill('45')
    await from('USDC on Base')
    // 90 of 105: no one network has it.
    await amount.fill('90')
    await page.getByText(/You have \$105\.00 in all, but on different networks/).waitFor()
    assert.ok(await page.getByRole('button', { name: /^Send ₦/ }).isDisabled(), 'not sent in parts')
    await shot('in-parts')
    await page.getByRole('button', { name: 'Use $49.75' }).click()
    await from('USDC on Base')
    // By hand, then back to Klyro.
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await shot('change')
    await page.getByRole('button', { name: /USDC\s*Stellar, 30/ }).click()
    await page.getByText('You picked this').waitFor()
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await page.getByRole('button', { name: 'Let Klyro choose' }).click()
    await from('USDC on Base')
    // A Stellar address, for more than Stellar holds.
    prepared = null
    await page.goto(`/app/pay?to=${FRIEND}`)
    await page.getByText('$105.00 in all, on 3 networks').waitFor()
    await amount.fill('10')
    await page.getByRole('button', { name: 'Review payment', exact: true }).waitFor()
    await amount.fill('40')
    await page.getByText('Your Stellar balance is short, so this pays').waitFor()
    await shot('stellar-short')
    await page.getByRole('button', { name: 'Continue with USDC on Base' }).click()
    await page.getByText('39.8 USDC').waitFor()
    assert.equal(await amount.inputValue(), '40', 'the amount came along')
    await page.getByRole('button', { name: 'Review payment' }).click()
    await page.getByText(/gets about 39.8 USDC on Stellar, at least 39.7/).waitFor()
    await page.getByText('Network fee: 0.02 USDC').waitFor()
    assert.deepEqual({ ...(prepared as Body), publicKey: 0 }, { wallet: WALLET, publicKey: 0, network: 'base', to: DEPOSIT, asset: 'USDC', amount: '40' })
    await shot('stellar-review')
    // Nothing on Stellar: the amount decides between the others, not whichever came first.
    onStellar = '0'
    await page.goto(`/app/pay?to=${FRIEND}`)
    await amount.fill('45')
    await page.getByRole('button', { name: 'Continue with USDC on Base' }).waitFor()
    await amount.fill('60')
    await page.getByText(/The most one payment can send is \$49\.75/).waitFor()
    onStellar = '30'
    // 70 is only on Solana.
    onSolana = { usdc: '80000000', sol: '50000000' }
    await page.goto(`/app/pay?to=${TO}&chain=arbitrum`)
    await amount.fill('70')
    if (phone) {
      await from('USDC on Solana')
      await shot('solana')
      await page.getByRole('button', { name: /^Send .*70/ }).click()
      const yes = page.getByRole('button', { name: /^(yes|send|continue)/i }).first()
      const what = page.getByText(/They get about 69.9 USDC on Arbitrum, at least 69.8/)
      for (let i = 0; i < 30 && !(await what.count()); i++) {
        if (await yes.isVisible().catch(() => false)) await yes.click().catch(() => {})
        await page.waitForTimeout(200)
      }
      await page.getByText(SOL_DEPOSIT).waitFor()
      await page.getByText('You send', { exact: true }).waitFor()
      await page.getByText('Opening the USDC account there').waitFor()
      assert.equal(await page.getByText('They receive', { exact: true }).count(), 0)
      await shot('solana-review')
      // No SOL for its fee: not picked, though it can still be chosen by hand.
      onSolana = { usdc: '80000000', sol: '1000' }
      await page.goto(`/app/pay?to=${TO}&chain=arbitrum`)
      await amount.fill('70')
    }
    await page.getByText('USDC on Base', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await page.getByRole('button', { name: /USDC\s*Solana, 80/ }).waitFor()
    onSolana = { usdc: '0', sol: '0' }
    console.log(`${kind} ok`)
  } catch (e) {
    await page.screenshot({ path: join(SHOTS, `failed-${kind}.png`), fullPage: true }).catch(() => {})
    throw e
  }
  await ctx.close()
}
try {
  await run('phone', { width: 390, height: 844 })
  await run('computer', { width: 1366, height: 900 })
} finally {
  await browser.close()
}
