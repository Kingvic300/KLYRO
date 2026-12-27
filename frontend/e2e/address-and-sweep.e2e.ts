/**
 * Address detection on Send, and "Move all to USDC", in a real browser at phone and computer size, with a stand-in API. Nothing real
 * is sent: it stops at the review of the first coin.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/address-and-sweep.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { bech32 } from '@scure/base'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-address-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const MINE = `0x${'1'.repeat(40)}`
/** MINE, as Injective spells it. */
const OWN_INJ = bech32.encode('inj', bech32.toWords(Uint8Array.from(Buffer.from(MINE.slice(2), 'hex'))))
const INJ_SWAP = `0x${'e'.repeat(40)}`
const VITALIK = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
const SOL = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const APTOS = `0x${'c'.repeat(64)}`
const PUB = 'BGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU='
const step = (s: string) => console.log('ok  ', s)
const shot = async (p: Page, name: string) => {
  assert.ok(await p.evaluate('document.documentElement.scrollWidth <= innerWidth'), `${name}: wider than the screen`)
  await p.screenshot({ path: join(SHOTS, `${name}.png`) })
}
const net = (id: string, name: string, chainId: number, native: string) => ({ id, name, chainId, native, usdc: MINE, explorer: 'https://x.test', toStellar: false, toNative: true })
const source = (chain: string, chainName: string, symbol: string, decimals: number) => ({ assetId: `${chain}-${symbol}`, chain, chainName, symbol, decimals })
const dest = (chain: string, chainName: string, symbol: string) => ({ assetId: `${chain}-${symbol}`, chain, chainName, symbol, decimals: 6 })
const FEE = '0.000006'
let ordered: { amount: string } | null = null
let sentAmount = ''
let expired = false

function answer(method: string, u: URL, body: any): [number, unknown] {
  const path = u.pathname
  if (path === '/v1/evm/wallet/config') return [200, { enabled: true, networks: [net('base', 'Base', 8453, 'ETH'), net('monad', 'Monad', 143, 'MON'), { ...net('injective', 'Injective', 1776, 'INJ'), toNative: false }] }]
  if (path.endsWith('/evm') && expired) return [401, { error: 'Sign in', code: 'unauthorized' }]
  if (path.endsWith('/evm')) return [200, { address: MINE, networks: [{ id: 'base', name: 'Base', deployed: true, inSync: true, recovery: null, balances: { USDC: '12', ETH: '0.0123456789' } }, { id: 'monad', name: 'Monad', deployed: true, inSync: true, recovery: null, balances: { USDC: '0', MON: '0.01' } }, { id: 'injective', name: 'Injective', deployed: false, inSync: null, recovery: null, balances: { USDC: '0', INJ: '2' } }] }]
  if (path === '/v1/evm/wallet/prepare') {
    if (body.to !== MINE) sentAmount = body.amount
    return [200, { id: null, challenge: null, blocked: body.to === MINE, preview: { title: `Send ${body.amount} ETH`, summary: '', risks: [], effects: [], fee: { amount: FEE, asset: 'ETH', usd: 0.01 }, feePaidBy: 'you' } }]
  }
  if (path === '/v1/sui/config') return [200, { enabled: false }]
  if (path === '/v1/stellar/receive/options') return [200, { available: true, sources: [source('base', 'Base', 'ETH', 18), source('base', 'Base', 'USDC', 6), source('monad', 'Monad', 'MON', 18), source('btc', 'Bitcoin', 'BTC', 8)], feeBps: 30, flatUsdc: 0.09 }]
  if (path.endsWith('/receive') && method === 'POST') {
    if (body.sourceAsset === 'monad-MON') return [400, { error: 'That is too small to move.', code: 'too_small' }]
    if (body.dry) return [200, { price: { netUsdc: '19.52', minNetUsdc: '19.3' } }]
    ordered = body
    return [200, { order: { id: 'o1', status: 'awaiting_deposit', amount: body.amount, refundTo: body.refundTo, payTo: null, deposit: { address: `0x${'d'.repeat(40)}`, memo: null }, from: { symbol: 'ETH', chainName: 'Base' }, netUsdc: '19.5', minNetUsdc: '19.3', expectedUsdc: '19.6', minUsdc: '19.4', klyroFeeBps: 30, klyroFlatUsdc: '0.09' }, timeEstimateSecs: 60 }]
  }
  if (path === '/v1/stellar/bridge/options') return [200, { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], evmOrigins: [], destinations: [dest('base', 'Base', 'USDC'), dest('bsc', 'BNB Chain', 'USDT'), dest('sol', 'Solana', 'USDC'), dest('sui', 'Sui', 'USDC'), dest('aptos', 'Aptos', 'USDC'), dest('btc', 'Bitcoin', 'BTC')] }]
  if (path === '/v1/cross-chain/routes') return [200, { routes: [] }]
  if (path === '/v1/market/balances') {
    const chain = u.searchParams.get('chain')
    return [200, { holdings: chain === 'evm' ? [{ symbol: 'BNB', amount: 1, coingeckoId: 'binancecoin', network: 'bnb' }] : chain === 'aptos' ? [{ symbol: 'APT', amount: 3, coingeckoId: 'aptos' }] : [], unavailable: [] }]
  }
  if (path.endsWith('/cross-chain/injective')) return [200, { own: OWN_INJ, address: 'inj1swap', evmAddress: INJ_SWAP, minInj: '0.5', gasKeptInj: '0.005', usdcPerInj: '5', fees: { bps: 10, flatUsdc: 0.09 }, swaps: [] }]
  if (path === '/v1/stellar/swap/quote') return [200, { amountOut: '0.6', minOut: '0.59', fee: '0.01', feeBps: 30, deadline: 1 }]
  if (path.endsWith('/btc') || path.endsWith('/gno')) return [200, { enabled: false, address: null }]
  if (path === '/v1/stellar/auth/challenge') return [200, { id: 'c1', nonce: 'n' }]
  if (path === '/v1/stellar/auth/verify') return [200, { token: 't' }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'testnet', tokens: [] }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '3' }, wasmHash: null }]
  if (process.env.DEBUG) console.log('[no answer]', method, path)
  return [404, { error: 'not in this test' }]
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  const run = async (kind: string, viewport: { width: number; height: number }) => {
    const ctx = await browser.newContext({ baseURL: WEB, viewport, serviceWorkers: 'block' })
    await ctx.route('http://klyro.test/**', async (r) => {
      const q = r.request()
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const [status, json] = answer(q.method(), new URL(q.url()), q.postData() ? q.postDataJSON() : null)
      return r.fulfill({ status, headers, json })
    })
    const page = await ctx.newPage()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.goto('/')
    await page.evaluate(`(() => {
      const rec = { kind: 'webauthn', credentialId: 'AAAA', publicKeySpki: '', publicKey: '${PUB}', rpId: 'localhost', label: 'p', createdAt: 1, signCount: 0 }
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: rec, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: Date.now() }, stellar: { address: '${WALLET}', createdAt: Date.now() }, locked: false, unlockedAt: Date.now() }))
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 1e9, address: '${WALLET}' }))
    })()`)
    const who = page.getByLabel('Who are you paying?')

    await page.goto('/app/pay')
    await who.fill(SOL)
    await page.getByRole('status').filter({ hasText: 'Solana address' }).waitFor()
    await shot(page, `${kind}-1-solana`)
    await who.fill(VITALIK.replace(/45$/, '46'))
    await page.getByText(/mistake in it/).waitFor()
    await shot(page, `${kind}-2-typo`)
    await who.fill(VITALIK)
    await page.getByText('It holds money on BNB Chain.').waitFor()
    await shot(page, `${kind}-3-evm`)
    await page.getByRole('button', { name: /BNB Chain/ }).click()
    await page.getByLabel('BNB Chain address').waitFor()
    step(`${kind}: a Solana address, a typo, and an 0x address already used on BNB Chain`)

    // On the send screen a pasted address picks its own network.
    await page.getByLabel('BNB Chain address').fill(SOL)
    await page.getByLabel('Solana address').waitFor()
    assert.equal(await page.getByLabel('Solana address').inputValue(), SOL)
    await shot(page, `${kind}-4-followed`)
    step(`${kind}: the network follows a pasted address`)

    await page.goto('/app/pay')
    await who.fill(APTOS)
    await page.getByText('It holds money on Aptos.').waitFor()
    await shot(page, `${kind}-5-aptos`)
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByLabel('Aptos address').waitFor()
    step(`${kind}: an Aptos address is not taken for a Sui one`)

    await page.goto('/app/tokens')
    await page.getByRole('button', { name: 'Move all to USDC' }).click()
    await page.getByText('That is too small to move.').waitFor()
    await page.getByRole('button', { name: 'Move 3 coins' }).waitFor()
    await page.getByRole('button', { name: 'Move 3 coins' }).scrollIntoViewIfNeeded()
    await shot(page, `${kind}-6-sweep`)
    await page.getByRole('button', { name: 'Move 3 coins' }).click()
    await page.getByRole('button', { name: /Skip XLM/ }).click()
    await page.getByText(/All your ETH on Base/).waitFor()
    await page.getByRole('button', { name: 'Confirm' }).scrollIntoViewIfNeeded()
    await shot(page, `${kind}-7-review`)
    // 0.0123456789 less the 0.000006 fee and 2% of it, in whole gwei.
    assert.equal(ordered!.amount, '0.012339558')
    assert.equal(sentAmount, ordered!.amount)
    step(`${kind}: all the ETH goes, less its fee; what is too small says so`)

    // Then the INJ, to the account's own swap address, less its fee.
    await page.getByRole('button', { name: 'Cancel' }).first().click()
    await page.getByText(/Your INJ goes to your own swap address/).waitFor()
    assert.equal(sentAmount, '1.99999388')
    await page.getByRole('button', { name: 'Confirm' }).scrollIntoViewIfNeeded()
    await shot(page, `${kind}-7b-inj`)
    await page.goto('/app/swap?from=INJ')
    // Their own address is shown, never the one Klyro holds the key of.
    await page.getByText(OWN_INJ).first().waitFor()
    assert.equal(await page.getByText('inj1swap').count(), 0)
    assert.ok(!(await page.content()).includes(INJ_SWAP))
    await page.getByText('From your wallet', { exact: true }).waitFor()
    await page.getByRole('button', { name: /Max/ }).click()
    await page.getByText(/You get about 9\.8/).waitFor()
    await shot(page, `${kind}-7c-inj-swap`)
    await page.goto('/app/receive?from=wallet&net=evm:injective:native')
    await page.getByRole('button', { name: 'Copy Injective address' }).waitFor()
    assert.match((await page.getByRole('button', { name: 'Copy Injective address' }).textContent())!, /inj1/)
    step(`${kind}: held INJ is swept, swapped, and has an inj1 address`)

    await page.goto('/app')
    await page.getByRole('link', { name: 'Move all to USDC' }).scrollIntoViewIfNeeded()
    await shot(page, `${kind}-8-home`)
    await page.getByRole('link', { name: 'Move all to USDC' }).click()
    await page.getByRole('button', { name: 'Move 3 coins' }).waitFor()
    await page.goto('/app/swap')
    await page.getByRole('link', { name: 'Move all to USDC' }).waitFor()
    await shot(page, `${kind}-9-swap`)
    expired = true
    await page.getByRole('link', { name: 'Move all to USDC' }).click()
    await page.getByText("Confirm it's you to include your coins on other networks.").waitFor()
    await page.getByRole('button', { name: 'Move 1 coin' }).waitFor()
    await shot(page, `${kind}-10-expired`)
    expired = false
    step(`${kind}: Home and Swap open it, and an expired sign-in is asked for`)
    await ctx.close()
  }
  await run('phone', { width: 390, height: 844 })
  await run('computer', { width: 1280, height: 900 })
} catch (e) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(SHOTS, 'failed.png') }).catch(() => {})
  throw e
} finally {
  await browser.close()
}
