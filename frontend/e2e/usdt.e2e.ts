/**
 * USDT held on Base and Monad, in a real browser with a stand-in API: it is on Receive with the right networks, Send asks the server to
 * send USDT (never the network's own coin), a cash-out from Monad pays with USDT, and USDT the bridge can't take is not offered there.
 * A Klyro ID takes it too: its public page opens MetaMask on the USDT contract, and Send pays the ID in USDT but never with Optimism's other one.
 * Nothing real is sent: it stops at the review.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/usdt.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-usdt-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const MINE = `0x${'1'.repeat(40)}`
const DEPOSIT = `0x${'d'.repeat(40)}`
const TO = '0x2bfa97B33A84811ae79Afad9cE8F8920C7d32635'
const PUB = 'BGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU='
const USDT = { base: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', monad: '0xe7cd86e13AC4309349F30B3435a9d337750fC82D', optimism: '0x01bFF41798a0BcF287b996046Ca68b395DbC1071' }
const ADA = 'CBADA7DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5QA'.slice(0, 56)
const OLD_USDT = '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58'
const takes = (id: string, name: string, chainId: number, native: string) => ({ id, name, assets: ['USDC', 'USDT', native], addressType: 'contract', chainId, tokens: { USDC: MINE, USDT: USDT[id as keyof typeof USDT] } })
const ADA_ON = [{ id: 'stellar', name: 'Stellar', assets: ['USDC', 'XLM'], addressType: 'contract', chainId: null, tokens: {} }, takes('base', 'Base', 8453, 'ETH'), takes('monad', 'Monad', 143, 'MON'), takes('optimism', 'Optimism', 10, 'ETH')]
const net = (id: string, name: string, chainId: number, native: string) => ({ id, name, chainId, native, usdc: MINE, ...(id in USDT ? { usdt: USDT[id as keyof typeof USDT] } : {}), explorer: 'https://x.test', toStellar: false, toNative: true })
const held = (id: string, name: string, balances: Record<string, string>) => ({ id, name, deployed: true, inSync: true, recovery: null, balances })
const source = (chain: string, chainName: string, symbol: string, decimals: number, token?: string) => ({ assetId: `${chain}-${symbol}`, chain, chainName, symbol, decimals, token })
/** What one browser asked the server for. The two run at once, so each keeps its own. */
interface Asked { prepared: any; cashed: any }

function answer(u: URL, body: any, asked: Asked): [number, unknown] {
  const path = u.pathname
  if (path === '/v1/evm/wallet/config') return [200, { enabled: true, networks: [net('base', 'Base', 8453, 'ETH'), net('monad', 'Monad', 143, 'MON'), net('optimism', 'Optimism', 10, 'ETH'), net('injective', 'Injective', 1776, 'INJ')] }]
  if (path.endsWith('/evm')) return [200, { address: MINE, networks: [held('base', 'Base', { USDC: '1', USDT: '7', ETH: '0' }), held('monad', 'Monad', { USDC: '0', USDT: '40', MON: '3' }), held('optimism', 'Optimism', { USDC: '0', USDT: '9', ETH: '0' }), held('injective', 'Injective', { USDC: '0', INJ: '0' })] }]
  if (path === '/v1/ids/ada/pay') return [200, { id: 'ada@klyro', name: 'ada', was: null, business: null, networks: ADA_ON, convert: { available: false, sources: [], feeBps: 30, flatUsdc: 0.09 } }]
  if (path.startsWith('/v1/ids/ada/pay/')) return [200, { address: TO, networkName: path.split('/').pop(), deposit: null }]
  if (path === '/v1/ids/ada') return [200, { id: 'ada@klyro', name: 'ada', was: null, address: ADA, tier: 'standard', networks: ADA_ON, business: null }]
  if (path === '/v1/stellar/usernames/ada') return [200, { name: 'ada', address: ADA }]
  if (path.endsWith('/id/resolve')) {
    const n = ADA_ON.find((x) => x.id === u.searchParams.get('network'))!
    return [200, { id: 'ada@klyro', name: 'ada', was: null, network: n.id, networkName: n.name, assets: n.assets, tokens: n.tokens, address: TO }]
  }
  if (path === '/v1/evm/wallet/prepare') {
    asked.prepared = body
    return [200, { id: 'p', challenge: '0x00', op: {}, blocked: false, preview: { title: `Send ${body.amount} ${body.asset}`, summary: '', risks: [], fee: { amount: '0.02', asset: body.asset, usd: 0.02 } } }]
  }
  // Optimism's is the older token, not the one this wallet holds.
  if (path === '/v1/stellar/receive/options') return [200, { available: true, sources: [source('monad', 'Monad', 'USDT', 6, USDT.monad.toLowerCase()), source('op', 'Optimism', 'USDT', 6, '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58'), source('tron', 'Tron', 'USDT', 6)], feeBps: 30, flatUsdc: 0.09 }]
  if (path === '/v1/stellar/cashout/options') return [200, { enabled: true, banks: [{ name: 'OPay', code: '100004' }], rate: 1500, feeBps: 50, feeMinUsdc: 0.02 }]
  if (path.endsWith('/cashout/verify-bank')) return [200, { accountName: 'ADA OBI', bankName: 'OPay' }]
  if (path.endsWith('/cashout/any')) {
    if (body.dry) return [200, { quote: { expectedNgn: '29000', minNgn: '28500', rate: '1500', amountUsdc: '19.33', klyroFeeUsdc: '0.1', swapFeeUsdc: '0.15' } }]
    asked.cashed = body
    return [200, { order: { id: 'cso_1', amountNgn: '29000', amountUsdc: '19.33', rate: '1500', bank: { name: 'OPay', code: '100004', accountLast4: '6789', accountName: 'ADA OBI' }, status: 'awaiting_deposit', from: body.from }, deposit: { chain: body.from.chain, asset: body.from.asset, amount: body.from.amount, address: DEPOSIT, memo: null, expiresAt: '2030-01-01T00:00:00Z' } }]
  }
  if (path === '/v1/stellar/bridge/options') return [200, { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], evmOrigins: [], destinations: ['base', 'monad'].map((c) => ({ assetId: `${c}-USDC`, chain: c, chainName: c === 'base' ? 'Base' : 'Monad', symbol: 'USDC', decimals: 6 })).concat([{ assetId: 'op-USDC', chain: 'op', chainName: 'Optimism', symbol: 'USDC', decimals: 6 }, { assetId: 'op-USDT', chain: 'op', chainName: 'Optimism', symbol: 'USDT', decimals: 6, token: OLD_USDT } as never]) }]
  if (path === '/v1/cross-chain/routes') return [200, { routes: [] }]
  if (path === '/v1/market/prices') return [200, Object.fromEntries([['stellar', 0.2], ['usd-coin', 1], ['tether', 1], ['ethereum', 3000], ['monad', 0.02]].map(([id, usd]) => [id, { usd, usd_24h_change: 0 }]))]
  if (path === '/v1/market/ngn') return [200, { rate: 1500, source: 'test' }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'mainnet', tokens: [] }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '3' }, wasmHash: null }]
  if (/\/(sui|btc|gno|sol)(\/config)?$/.test(path)) return [200, { enabled: false, address: null }]
  if (/\/(timeline|incoming|sends)$/.test(path)) return [200, { items: [] }]
  if (process.env.DEBUG) console.log('[no answer]', path)
  return [404, { error: 'not in this test' }]
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
async function run(kind: string, viewport: { width: number; height: number }) {
  const asked: Asked = { prepared: null, cashed: null }
  const ctx = await browser.newContext({ baseURL: WEB, viewport, serviceWorkers: 'block', reducedMotion: 'reduce' })
  await ctx.route((u) => u.protocol.startsWith('http') && u.origin !== new URL(WEB).origin, (r) => r.abort())
  await ctx.route('http://klyro.test/**', (r) => {
    const q = r.request()
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const [status, json] = answer(new URL(q.url()), q.postData() ? q.postDataJSON() : null, asked)
    return r.fulfill({ status, headers, json })
  })
  await ctx.addInitScript(([wallet, pub]) => {
    sessionStorage.setItem('klyro.session', '1')
    // The app reloads itself once when a file fails to load, and that can cut a page change here short.
    sessionStorage.setItem('klyro.reloaded', String(Date.now()))
    localStorage.setItem('klyro.tour.done', '1')
    localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 1e9, address: wallet }))
    localStorage.setItem('klyro.v1', JSON.stringify({ amountUnit: 'asset', account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKeySpki: '', publicKey: pub, rpId: 'localhost', label: 'p', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
  }, [WALLET, PUB] as const)
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  const shot = async (p: Page, name: string) => {
    assert.ok(await p.evaluate('document.documentElement.scrollWidth <= innerWidth'), `${name}: wider than the screen`)
    await p.screenshot({ path: join(SHOTS, `${kind}-${name}.png`), fullPage: true })
  }
  // The app reloads when a part of a page fails to load, which leaving mid-load looks like: let the last page finish first.
  const go = async (to: string) => (await page.waitForLoadState('networkidle'), page.goto(to))
  try {
    await go('/app/receive?from=wallet&net=evm:base:usdc')
    await page.getByRole('button', { name: /^Coin/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: /USDT/ }).click()
    await page.getByText(/Send only .*USDT.* on the Monad network/).waitFor()
    await page.getByRole('button', { name: /^Network/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: /Base/ }).click()
    await page.getByText(/Send only .*USDT.* on the Base network/).waitFor()
    await page.getByText(/USDT on Base can be held and sent on Base only/).waitFor()
    await shot(page, 'receive')
    console.log(`ok   ${kind}: Receive takes USDT on Base, and says what it can do there`)

    asked.prepared = null
    await go(`/app/pay?to=${TO}&chain=monad`)
    const change = page.getByRole('button', { name: 'Change what pays' })
    await change.click()
    await page.getByRole('button', { name: /USDT\s*Monad, 40/ }).click()
    await page.getByLabel('Amount').fill('40')
    await page.getByText(/send at most .*39.75 USDT/).waitFor()
    await page.getByLabel('Amount').fill('25')
    await page.getByRole('button', { name: /^Send .*25 USDT/ }).click()
    const fee = page.getByText('Network fee: 0.02 USDT')
    const yes = page.getByRole('button', { name: /^(yes|send|continue)/i }).first()
    await Promise.race([yes.waitFor(), fee.waitFor()])
    if (!(await fee.count())) await yes.click()
    await fee.waitFor()
    assert.deepEqual({ ...asked.prepared, publicKey: 0 }, { wallet: WALLET, publicKey: 0, network: 'monad', to: TO, asset: 'USDT', amount: '25' })
    await shot(page, 'send')
    console.log(`ok   ${kind}: Send asks for USDT on Monad, fee in USDT`)

    asked.prepared = null
    await go('/app/cash-out')
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await page.getByRole('button', { name: /USDT\s*Monad/ }).click()
    assert.equal(await page.getByRole('button', { name: /USDT\s*(Base|Optimism)/ }).count(), 0, 'only USDT the bridge takes')
    await page.getByRole('button', { name: 'OPay' }).first().click()
    await page.getByLabel('Account number').fill('0123456789')
    await page.getByText('ADA OBI').waitFor()
    await page.getByRole('button', { name: /Max/ }).click()
    await page.getByText('About ₦29,000').waitFor()
    await page.getByRole('button', { name: 'Continue to review' }).click()
    await page.getByText(/About ₦29,000 goes to OPay ••6789/).waitFor()
    await fee.waitFor()
    assert.deepEqual(asked.cashed.from, { chain: 'monad', asset: 'USDT', amount: '39.75', refundTo: MINE })
    assert.deepEqual({ ...asked.prepared, publicKey: 0 }, { wallet: WALLET, publicKey: 0, network: 'monad', to: DEPOSIT, asset: 'USDT', amount: '39.75' })
    await shot(page, 'cash-out')
    console.log(`ok   ${kind}: a cash-out from Monad pays with USDT`)

    await go('/pay/ada')
    await page.getByRole('button', { name: /^Coin/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: /USDT/ }).click()
    await page.getByText(/Send only USDT on Base/).waitFor()
    await page.getByLabel('Amount').fill('20')
    const metamask = (chain: number, token: string) => `https://link.metamask.io/send/${token}@${chain}/transfer?address=${TO}&uint256=20000000`
    assert.equal(await page.getByRole('link', { name: /Open in MetaMask/ }).getAttribute('href'), metamask(8453, USDT.base))
    await shot(page, 'pay-link')
    await page.getByRole('button', { name: /^Coin/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: /ETH/ }).click()
    await page.getByLabel('Amount').fill('0.5')
    assert.equal(await page.getByRole('link', { name: /Open in MetaMask/ }).getAttribute('href'), `https://link.metamask.io/send/${TO}@8453?value=500000000000000000`)
    console.log(`ok   ${kind}: a payment link opens MetaMask on the USDT contract, and ETH still as ETH`)

    asked.prepared = null
    await go('/app/pay?to=ada@klyro')
    await page.getByRole('button', { name: 'Monad', exact: true }).click()
    await change.click()
    await page.getByRole('button', { name: /USDT\s*Monad, 40/ }).click()
    await page.getByLabel('Amount').fill('25')
    await page.getByRole('button', { name: /^Send .*25 USDT/ }).click()
    await Promise.race([yes.waitFor(), fee.waitFor()])
    if (!(await fee.count())) await yes.click()
    await fee.waitFor()
    assert.deepEqual({ ...asked.prepared, publicKey: 0 }, { wallet: WALLET, publicKey: 0, network: 'monad', to: TO, asset: 'USDT', amount: '25' })
    await shot(page, 'pay-id')
    // Typed as a plain address, both coins are there: the choice below is missing because of the ID, not because the bridge has none.
    const receives = async () => {
      await page.getByText('They get', { exact: true }).waitFor()
      return page.getByText('They receive', { exact: true }).locator('..').getByText('USDT', { exact: true }).count()
    }
    await go('/app/pay?to=ada@klyro')
    await page.getByRole('button', { name: 'Optimism', exact: true }).click()
    if (!(await page.getByText('USDC on Stellar', { exact: true }).count())) (await change.click(), await page.getByRole('button', { name: /USDC\s*Stellar/ }).click())
    await page.getByLabel('Amount').waitFor()
    await shot(page, 'pay-id-optimism')
    assert.equal(await receives(), 0, 'the older USDT is not offered')
    console.log(`ok   ${kind}: Send pays a Klyro ID in USDT, and never with Optimism's other USDT`)
  } catch (e) {
    await page.screenshot({ path: join(SHOTS, `failed-${kind}.png`), fullPage: true }).catch(() => {})
    throw e
  }
  await ctx.close()
}
try {
  // One after the other: two at once is too much for a busy machine, and pages time out.
  await run('phone', { width: 390, height: 844 })
  await run('computer', { width: 1280, height: 900 })
} finally {
  await browser.close()
}
