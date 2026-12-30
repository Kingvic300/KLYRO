/**
 * Send to an 0x address: Klyro picks the dollars that pay. With MON picked instead, it is reviewed as a send on Monad itself
 * (no bridge), and the wallet's own address is refused. An inj1… address goes to Injective, and nowhere else. Also a swap that is approved once, to its end. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/send-from-monad.e2e.ts [folder for screenshots]     (ONLY=phone or ONLY=computer for one half)
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { bech32 } from '@scure/base'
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
const crossed: Record<string, unknown>[] = []
const INJ = bech32.encode('inj', bech32.toWords(Buffer.from(TO.slice(2), 'hex')))
const FRIEND = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
const DEPOSIT = '0x4444444444444444444444444444444444444444'
const far = (status: string) => ({ id: 'bin_1', from: { chain: 'monad', chainName: 'Monad', symbol: 'MON' }, amount: '100', deposit: { address: DEPOSIT, memo: null }, refundTo: MINE, payTo: FRIEND, paidBack: false, netUsdc: '0.78', minNetUsdc: '0.77', expectedUsdc: '0.9', minUsdc: '0.89', klyroFeeBps: 30, klyroFlatUsdc: '0.1', status, credited: status === 'credited' ? '0.78' : null, creditTx: status === 'credited' ? 'ab'.repeat(32) : null, error: null, deadline: new Date().toISOString(), createdAt: new Date().toISOString() })
let swap = 'swapping'
const net = (id: string, name: string, native: string, chainId: number) => ({ id, name, chainId, native, usdc: MINE, explorer: 'https://x.test', toStellar: false, toNative: true })
const transfer = () => ({ id: 'xc_test', from: 'stellar', to: 'monad', toName: 'Monad', recipient: MINE, amount: '10', fee: '0.11', networkFee: '0.01', status: swap === 'swapped' ? 'completed' : swap === 'returned' ? 'refunded' : 'attested', stages: { paid: 'a', burned: 'b', attested: true, minted: 'c' }, received: '10', refund: swap === 'returned' ? { amount: '10.11', tx: 'r' } : null, error: null, swap: { asset: 'MON', minOut: '1110', out: swap === 'swapped' ? '1122.4' : null, state: swap, explorer: swap === 'swapped' ? 'https://x.test/tx' : null }, explorer: { burn: null, mint: null }, deadline: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
const HASH = (c: string) => c.repeat(64)
const PM = 'GCPXPAYMASTER'
function answer(path: string, body: Record<string, unknown> | null): unknown {
  if (path === '/v1/stellar/receive/options') return { available: true, sources: [{ assetId: 'mon', chain: 'monad', chainName: 'Monad', symbol: 'MON', decimals: 18 }] }
  if (path === `/v1/stellar/accounts/${WALLET}/receive` && body) return body.dry ? { price: { netUsdc: '0.78', minNetUsdc: '0.77' } } : { order: far('awaiting_deposit'), timeEstimateSecs: 30, firstTime: true }
  if (path === `/v1/stellar/accounts/${WALLET}/receive/bin_1`) return { order: far('credited') }
  if (path === `/v1/stellar/receipts/${'ab'.repeat(32)}`) return { hash: 'ab'.repeat(32), network: 'mainnet', from: WALLET, title: 'Send 10 USDC', payments: [{ asset: 'USDC', delta: '-10', counterparty: WALLET }], status: 'confirmed', at: new Date().toISOString(), feePaidBy: 'you', explorer: 'https://x.test', arrives: { amount: '1122.4', asset: 'MON', network: 'Monad', exact: false, state: 'arrived' } }
  if (path === `/v1/stellar/accounts/${WALLET}/bridge` && body?.dry) return { preview: { amountOut: '4.87', minOut: '4.82', symbol: 'USDC', timeEstimateSecs: 30 } }
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [], paymaster: PM }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '20', XLM: '30' }, wasmHash: null }
  if (path === `/v1/stellar/accounts/${WALLET}/incoming`) return { items: [{ asset: 'USDC', from: PM, amount: '0.5915', at: new Date().toISOString(), tx: HASH('5'), why: 'refund', refundOf: HASH('a') }] }
  if (path === `/v1/stellar/accounts/${WALLET}/timeline`)
    return { items: [
      { id: 'e1', kind: 'transfer', title: 'Send 0.5915 USDC', status: 'confirmed', at: new Date(Date.now() - 360_000).toISOString(), tx: HASH('a'), detail: { action: { type: 'transfer', asset: 'USDC', to: PM, amount: '0.5915', memo: 'Bridge brg_1' } } },
      { id: 'e2', kind: 'bridge', title: 'Sent', status: 'confirmed', at: new Date(Date.now() - 350_000).toISOString(), tx: null, detail: { orderId: 'brg_1', recipient: TO, chainName: 'Monad' } },
    ] }
  if (path === `/v1/stellar/accounts/${WALLET}/sends`) return { items: [{ id: '7', network: 'Monad', to: TO, asset: 'MON', amount: '20', tx: `0x${HASH('c')}`, status: 'confirmed', at: new Date(Date.now() - 60_000).toISOString(), explorer: `https://monadscan.com/tx/0x${HASH('c')}` }] }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/prices') return Object.fromEntries(['stellar', 'usd-coin', 'sui', 'monad', 'ethereum'].map((id) => [id, { usd: id === 'monad' ? 0.009 : 1, usd_24h_change: 0 }]))
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  if (path === '/v1/evm/wallet/config') return { enabled: true, networks: [net('base', 'Base', 'ETH', 8453), net('monad', 'Monad', 'MON', 143)] }
  if (path === `/v1/stellar/accounts/${WALLET}/evm`) return { address: MINE, networks: [{ id: 'base', name: 'Base', balances: { USDC: '0', ETH: '0' } }, { id: 'monad', name: 'Monad', balances: { USDC: '0.4', MON: '500' } }] }
  if (path === `/v1/stellar/accounts/${WALLET}/cross-chain` && body) return (crossed.push(body), null)
  if (path === '/v1/cross-chain/routes') return { routes: ['base', 'injective'].map((to) => ({ from: 'stellar', to, token: 'USDC', protocol: 'cctp', nativeUsdc: true, available: true, reason: null, fees: { klyroBps: 10, flatUsdc: 0.09, protocol: '0', network: '' }, limits: { minUsdc: 1, maxUsdc: 10000 }, etaSecs: null, etaNote: null, notes: [] })) }
  if (path === '/v1/cross-chain/fee') return { to: 'base', networkFee: '0.01', feeBps: 10 }
  if (path === '/v1/stellar/bridge/options') return { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], evmOrigins: [{ chain: 'monad', assets: ['USDC', 'MON'] }], destinations: [{ assetId: 'm', chain: 'monad', chainName: 'Monad', symbol: 'MON', decimals: 18 }, { assetId: 'u', chain: 'monad', chainName: 'Monad', symbol: 'USDC', decimals: 6 }, { assetId: 'b', chain: 'base', chainName: 'Base', symbol: 'USDC', decimals: 6 }] }
  if (path === `/v1/stellar/accounts/${WALLET}/bridge`) return (bridged++, { items: [] })
  if (path === '/v1/evm/wallet/prepare') return { id: 'p1', challenge: '0x00', op: {}, blocked: false, preview: { title: 'Send 25 MON', summary: '', risks: [], fee: { amount: '0.1', asset: 'MON', usd: 0.001 } } }
  if (path === `/v1/stellar/accounts/${WALLET}/cross-chain/xc_test`) return { transfer: transfer() }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const phone of process.env.ONLY ? [process.env.ONLY === 'phone'] : [true, false]) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', serviceWorkers: 'block' })
    // Nothing outside this test: a slow network must not slow it down.
    await ctx.route((u) => u.protocol.startsWith('http') && u.origin !== new URL(WEB).origin, (r) => r.abort())
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const path = new URL(r.request().url()).pathname
      if (path === '/v1/evm/wallet/prepare') prepared = r.request().postDataJSON() as Record<string, unknown>
      const json = answer(path, r.request().postData() ? (r.request().postDataJSON() as Record<string, unknown>) : null)
      return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
    })
    await ctx.addInitScript((wallet) => {
      sessionStorage.setItem('klyro.session', '1')
      // No tour and no year-end banner over it.
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
      localStorage.setItem('klyro.v1', JSON.stringify({ amountUnit: 'asset', account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    }, WALLET)
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `${n}-${phone ? 'phone' : 'computer'}.png`), fullPage: true })
    prepared = null
    await page.goto(`/app/pay?to=${TO}`)
    await page.getByText('Send on Monad', { exact: true }).waitFor({ timeout: 15_000 })
    const mon = page.getByRole('button', { name: /MON\s*Monad, 500/ })
    const change = page.getByRole('button', { name: 'Change what pays' })
    await page.getByText('USDC on Monad', { exact: true }).waitFor()
    // More than Monad holds: the Stellar balance pays.
    await page.getByLabel('Amount').fill('5')
    await page.getByText('USDC on Stellar', { exact: true }).waitFor()
    await shot('auto-from-stellar')
    await page.getByLabel('Amount').fill('20.2')
    await page.getByText(/The most one payment can send is/).waitFor()
    await page.getByLabel('Amount').fill('')
    await change.click()
    await mon.click()
    await page.getByText('You picked this').waitFor()
    await page.getByLabel('Amount').fill('25')
    await shot('monad-form')
    bridged = 0
    await page.getByRole('button', { name: 'Send ₦313 (25 MON)' }).click()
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
    // To Injective: the only network offered, and the 0x form of the address is what is sent to.
    await page.goto(`/app/pay?to=${INJ}`)
    await page.getByText(/They get USDC on Injective\. To send INJ/).waitFor()
    await page.getByLabel('Amount').fill('5')
    await page.getByText('5.105 USDC').waitFor()
    await shot('injective')
    crossed.length = 0
    await page.getByRole('button', { name: 'Send ₦6,965 (5 USDC)' }).click()
    for (let i = 0; i < 20 && !crossed.length; i++) {
      if (await yes.first().isVisible().catch(() => false)) await yes.first().click().catch(() => {})
      await page.waitForTimeout(200)
    }
    assert.deepEqual(crossed[0], { to: 'injective', recipient: TO.toLowerCase(), amount: '5' })
    // To a Stellar address, with MON.
    await page.goto(`/app/pay?to=${FRIEND}`)
    await change.click()
    await mon.click()
    await page.getByLabel('Amount').fill('100')
    await page.getByText('0.78 USDC').waitFor()
    await shot('stellar-from-monad')
    await page.getByRole('button', { name: 'Review payment' }).click()
    await page.getByText(/gets about 0.78 USDC on Stellar, at least 0.77/).waitFor()
    await page.getByRole('button', { name: 'Confirm', exact: true }).waitFor()
    assert.equal(prepared!.to, DEPOSIT)
    await shot('stellar-from-monad-review')
    await page.goto('/app/pay?follow=bin_1')
    await page.getByText(/got 0.78 USDC/).waitFor()
    // To another network: what arrives is priced before sending, and is on the receipt.
    await page.goto(`/app/pay?to=${TO}&chain=base`)
    await change.click()
    await mon.click()
    await page.getByLabel('Amount').fill('500')
    await page.getByText(/send at most .*498 MON/).waitFor()
    await page.getByLabel('Amount').fill('490')
    await page.getByText('4.87 USDC').waitFor()
    // The list of networks: each with its own logo, and what can be received there.
    await page.getByRole('button', { name: /^Base$/ }).click()
    const list = page.getByRole('listbox', { name: 'To network' })
    await list.getByRole('option', { name: /Injective/ }).waitFor()
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('[role=listbox] [role=option] img')].every((x) => x.complete && x.naturalWidth > 0))
    assert.equal(await list.getByRole('option').count(), await list.locator('[role=option] img').count(), 'a logo on every network')
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(SHOTS, `networks-${phone ? 'phone' : 'computer'}.png`) })
    // Injective takes only dollars from Stellar: picking it stops paying with MON.
    await list.getByRole('option', { name: /Injective/ }).click()
    await page.getByText('USDC on Stellar', { exact: true }).waitFor()
    await shot('monad-to-base')
    await page.goto(`/receipt/${'ab'.repeat(32)}`)
    await page.getByText('About 1,122.4 MON on Monad').waitFor()
    await shot('receipt')
    // A refund says so, on both rows, and shows its whole ID.
    await page.goto('/app/history')
    await page.getByText('Klyro refund').first().waitFor()
    assert.equal(await page.getByText('Bought with naira').count(), 0)
    await page.getByText('Refunded', { exact: true }).waitFor()
    await shot('history-refund')
    await page.getByRole('button', { name: /^Klyro refund/ }).first().click()
    await page.getByText(HASH('5')).waitFor()
    await page.getByRole('link', { name: 'Verify' }).waitFor()
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(SHOTS, `refund-sheet-${phone ? 'phone' : 'computer'}.png`) })
    // A send made on Monad is in the history, and is checked on Monad.
    await page.goto('/app/history')
    await page.getByText('Sent on Monad').click()
    await page.getByText(`0x${HASH('c')}`).waitFor()
    assert.match((await page.getByRole('link', { name: 'Verify' }).getAttribute('href'))!, /^https:\/\/monadscan\.com\/tx\/0xc/)
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(SHOTS, `monad-sheet-${phone ? 'phone' : 'computer'}.png`) })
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
