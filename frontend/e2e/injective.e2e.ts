/**
 * INJ on Send, Swap (both ways) and Buy with naira, in a real browser at phone and computer size, with a stand-in API. Nothing real is
 * sent: it checks what the screens show and what they ask the server for.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/injective.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-injective-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const INJ = 'inj17mxtp9t9mawdxh5cd2u96lgsdw02ysq4r02u6f'
const NEW = 'GDJ4JZXZELZD737NVFORH4PSSQDWFDZTKW3AIDKHYQG23ZXBPDGGQBJK'
const HEX = '0xf6ccb09565df5cd35e986ab85d7d106b9ea24015'
const PUB = 'BGsX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT+NC4v4af5uO5+tKfA+eFivOM1drMV7Oy7ZAaDe/UfU='
const step = (s: string) => console.log('ok  ', s)
const shot = async (p: Page, name: string) => {
  const wide = await p.evaluate('document.documentElement.scrollWidth > innerWidth')
  await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
  assert.ok(!wide, `${name}: wider than the screen`)
}
const route = { from: 'stellar', to: 'injective', token: 'USDC', protocol: 'cctp', nativeUsdc: true, available: true, reason: null, fees: { klyroBps: 10, flatUsdc: 0.09, protocol: '0', network: 'x' }, limits: { minUsdc: 1, maxUsdc: 10000 }, swapsTo: 'INJ', swapsBy: 'LI.FI', etaSecs: null, etaNote: null, notes: [] }
let swapped: any = null
let created: any = null
let bought: any = null

let ownWallet = false
function answer(method: string, u: URL, body: any): [number, unknown] {
  const path = u.pathname
  if (path === '/v1/cross-chain/routes') return [200, { routes: [route] }]
  if (path === '/v1/cross-chain/fee') return [200, { to: 'injective', networkFee: '0.01', feeBps: 10 }]
  if (path === '/v1/cross-chain/swap/quote') {
    const n = Number(u.searchParams.get('amount'))
    if (n < 1.1) return [400, { error: 'Swap at least 1.1 USDC into INJ.', code: 'too_small' }]
    return [200, { asset: 'INJ', amountOut: String(n / 5.2), minOut: String((n / 5.2) * 0.99), networkFee: '0.01', fee: String(n * 0.001 + 0.1), total: String(+(n * 1.001 + 0.1).toFixed(6)) }]
  }
  if (path.endsWith('/cross-chain/injective')) return [200, { address: INJ, evmAddress: HEX, minInj: '0.5', gasKeptInj: '0.005', usdcPerInj: '5.2', fees: { bps: 10, flatUsdc: 0.09 }, swaps: [{ id: 'a', inj: '3', stage: 'moving', usdc: '15.4', fee: '0.1', note: null, createdAt: new Date().toISOString() }] }]
  if (path.endsWith('/cross-chain') && method === 'POST') return ((created = body), [400, { error: 'Stopped here by the test.', code: 'x' }])
  if (path === '/v1/stellar/bridge/options') return [200, { available: true, origins: [{ chain: 'stellar', assets: ['USDC', 'XLM'] }], evmOrigins: [], destinations: [{ assetId: 'sol', chain: 'sol', chainName: 'Solana', symbol: 'SOL', decimals: 9 }] }]
  if (path.endsWith('/buy/options')) return [200, { enabled: true, minNgn: 1000, maxNgn: 1000000, destinations: [{ assetId: 'klyro:injective:inj', chain: 'injective', chainName: 'Injective', symbol: 'INJ', decimals: 18, ...(ownWallet ? { recipient: HEX } : { recipient: '', typed: true }) }, { assetId: 'klyro:injective:usdc', chain: 'injective', chainName: 'Injective', symbol: 'USDC', decimals: 6, ...(ownWallet ? { recipient: HEX } : { recipient: '', typed: true }) }] }]
  if (path.endsWith('/buy/quote')) return [200, { amountNgn: body.amountNgn, rate: 1500, usdc: '13.33', fees: { klyroUsdc: '0.2', bridgeUsdc: '0.01' }, expectedOut: '2.52', minOut: '2.49', timeEstimateSecs: 780, to: { chain: 'injective', chainName: 'Injective', symbol: 'INJ', recipient: '' } }]
  if (path.endsWith('/buy') && method === 'POST') return ((bought = body), [400, { error: 'Stopped here by the test.', code: 'x' }])
  if (path.endsWith('/buy') || path.endsWith('/onramp/orders')) return [200, { items: [] }]
  if (path === '/v1/stellar/onramp/options') return [200, { enabled: true, rate: 1500, feeBps: 100, minNgn: 1000, maxNgn: 1000000 }]
  if (path.endsWith('/onramp/customer')) return [200, { customer: { firstName: 'A', lastName: 'B', email: 'a@b.test', phone: '1', verified: true, bankName: null, accountLast4: null, bankAccountName: null, nameMatches: true } }]
  if (path.endsWith('/onramp')) return [200, { enabled: true, items: [], rate: 1500, feeBps: 100, minNgn: 1000, maxNgn: 1000000, customer: { verified: true }, verified: true }]
  if (path === '/v1/evm/wallet/config' || path === '/v1/sui/config') return [200, { enabled: false }]
  if (path === '/v1/stellar/receive/options') return [200, { available: false, sources: [] }]
  if (path === '/v1/stellar/swap/quote') {
    const n = Number(u.searchParams.get('amount'))
    return [200, { from: 'USDC', to: 'XLM', amount: String(n), fee: '0', feeBps: 0, amountOut: String(n * 2.5), minOut: String(n * 2.475), slippageBps: 100, price: 2.5, router: '', network: 'mainnet', deadline: 9999999999 }]
  }
  if (path === '/v1/stellar/prepare' && body.action?.type === 'swap') return ((swapped = body.action), [200, { id: 'p', payload: 'AAAA', blocked: false, preview: { kind: 'swap', feePaidBy: 'you', names: {}, title: 'Swap 2 USDC for XLM', summary: '', network: 'mainnet', effects: [{ delta: '-2', asset: 'USDC', counterparty: NEW }], fee: { amount: '0.01', asset: 'USDC' }, swapFee: { asset: 'USDC', amount: '0.005', bps: 20 }, risks: [] } }])
  if (path === '/v1/stellar/prepare' && JSON.stringify(body).includes(NEW)) return [200, { id: null, payload: null, blocked: true, preview: { title: 'Send 1 USDC', summary: '', network: 'mainnet', effects: [{ delta: '-1', asset: 'USDC', counterparty: NEW }], names: {}, kind: 'transfer', feePaidBy: 'you', fee: { amount: '0.01', asset: 'USDC' }, risks: [{ level: 'block', code: 'missing', title: 'It does not exist on mainnet', explain: 'A new Stellar account must first receive XLM.' }] } }]
  if (path === '/v1/market/ngn') return [200, { rate: 1500, source: 'market' }]
  if (path === '/v1/market/prices') return [200, { 'usd-coin': { usd: 1 }, stellar: { usd: 0.4 }, ethereum: { usd: 3000 }, monad: { usd: 0.03 }, sui: { usd: 2 }, 'injective-protocol': { usd: 5.2 } }]
  if (path === '/v1/stellar/auth/challenge') return [200, { id: 'c1', nonce: 'n' }]
  if (path === '/v1/stellar/auth/verify') return [200, { token: 't' }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'mainnet', tokens: [] }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '50', XLM: '3' }, wasmHash: null }]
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
    if (process.env.DEBUG) page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text().slice(0, 200)))
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.goto('/')
    await page.evaluate(`(() => {
      const rec = { kind: 'webauthn', credentialId: 'AAAA', publicKeySpki: '', publicKey: '${PUB}', rpId: 'localhost', label: 'p', createdAt: 1, signCount: 0 }
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: rec, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: Date.now() }, stellar: { address: '${WALLET}', createdAt: Date.now() }, locked: false, unlockedAt: Date.now() }))
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 1e9, address: '${WALLET}' }))
    })()`)

    // Send: INJ is offered beside USDC, priced, and asked for by the 0x form of the address.
    await page.goto(`/app/pay?chain=injective&to=${INJ}&bridge=1`)
    await page.getByLabel('Injective address').waitFor().catch(async (e) => (await shot(page, `${kind}-stuck`), Promise.reject(e)))
    if (!(await page.getByLabel('Injective address').inputValue())) await page.getByLabel('Injective address').fill(INJ)
    await page.getByText(/To send INJ, pick it/).waitFor()
    await page.getByRole('radio', { name: 'INJ' }).or(page.getByRole('button', { name: 'INJ', exact: true })).first().click()
    await page.getByLabel('Amount in naira').fill('1500')
    await page.getByText('INJ needs at least ₦1,650 (1.1 USDC).').waitFor()
    await page.getByRole('button', { name: 'Use ₦1,650' }).click()
    await page.getByText('= 1.1 USDC').waitFor()
    await page.getByLabel('Amount in naira').fill('7500')
    await page.getByText('= 5 USDC').waitFor()
    await page.getByText(/0\.96\d* INJ/).first().waitFor()
    await shot(page, `${kind}-1-send`)
    created = null
    await page.getByRole('button', { name: 'Send ₦7,500 (5 USDC)' }).click()
    const yes = page.getByRole('button', { name: /yes|send/i }).last()
    if (!created) await yes.click().catch(() => {})
    await page.getByText('Stopped here by the test.').first().waitFor().catch(async (e) => (await shot(page, `${kind}-stuck`), Promise.reject(e)))
    assert.equal(created.recipient, HEX)
    assert.equal(created.amount, '5')
    assert.ok(Number(created.swap.minOut) > 0.95)
    step(`${kind}: Send delivers INJ`)

    await page.goto('/app/swap')
    await page.getByRole('button', { name: /You receive: .* Change token/ }).click()
    await page.getByRole('button', { name: /^INJ/ }).click()
    await page.getByLabel('Address on Injective').fill('inj1wrong')
    await page.getByText(/not an Injective address/).waitFor()
    await page.getByLabel('Address on Injective').fill(INJ)
    await page.locator('input[data-amount]').fill('5')
    await page.getByText('USDC → Circle → LI.FI → INJ on Injective').waitFor()
    await shot(page, `${kind}-2-swap-to`)
    created = null
    await page.getByRole('button', { name: 'Review swap' }).click()
    await page.getByText('Stopped here by the test.').first().waitFor()
    assert.equal(created.recipient, HEX)
    step(`${kind}: Swap into INJ`)

    await page.getByRole('button', { name: /You pay: .* Change token/ }).click()
    await page.getByRole('button', { name: /^INJ/ }).click()
    await page.getByText(INJ).first().waitFor()
    // Cards further down appear as the page is scrolled.
    await page.mouse.move(200, 400)
    await page.mouse.wheel(0, 700)
    await page.getByLabel('Amount of INJ').fill('4')
    await page.getByText('20.66 USDC').waitFor()
    await page.getByText(/≈ ₦30,9/).waitFor()
    await shot(page, `${kind}-3-swap-from`)
    step(`${kind}: Swap from INJ`)

    await page.goto('/app/buy')
    await page.getByRole('radio', { name: /INJ/ }).click().catch(async (e) => (await shot(page, `${kind}-stuck`), Promise.reject(e)))
    await page.getByLabel('You pay').fill('20000')
    await page.getByText('≈ 2.52 INJ').waitFor()
    const go = page.getByRole('button', { name: 'Get bank details' })
    assert.ok(await go.isDisabled())
    await page.getByLabel('Your Injective address').fill(INJ)
    await shot(page, `${kind}-4-buy`)
    await go.click()
    await page.getByText('Stopped here by the test.').first().waitFor()
    assert.deepEqual([bought.destAsset, bought.recipient], ['klyro:injective:inj', HEX])
    step(`${kind}: Buy INJ with naira`)

    // With a wallet of their own on Injective it goes there, and no address is asked for.
    ownWallet = true
    await page.goto('/app/buy')
    await page.getByRole('radio', { name: /INJ/ }).click()
    await page.getByLabel('You pay').fill('20000')
    await page.getByText('Your Klyro Injective wallet').waitFor()
    assert.equal(await page.getByLabel('Your Injective address').count(), 0)
    await shot(page, `${kind}-4-buy-own`)
    await page.getByRole('button', { name: 'Get bank details' }).click()
    await page.getByText('Stopped here by the test.').first().waitFor()
    assert.deepEqual([bought.destAsset, bought.recipient], ['klyro:injective:inj', undefined])
    ownWallet = false
    step(`${kind}: Buy INJ into their own wallet, no address asked`)

    // USDC to a Stellar address nobody has used: stopped, with the way to open it.
    await page.goto(`/app/pay?to=${NEW}&asset=USDC&amount=1`)
    await page.getByRole('button', { name: /^Review payment/ }).click().catch(async (e) => (await shot(page, `${kind}-stuck`), Promise.reject(e)))
    await page.getByRole('link', { name: 'Open it with 2 XLM' }).waitFor({ timeout: 6000 }).catch(async (e) => (await shot(page, `${kind}-stuck`), Promise.reject(e)))
    await shot(page, `${kind}-6-new-address`)
    await page.getByRole('link', { name: 'Open it with 2 XLM' }).click()
    await page.getByLabel('Amount in XLM').waitFor()
    assert.equal(await page.getByLabel('Amount in XLM').inputValue(), '2')
    assert.ok(await page.getByRole('radio', { name: /XLM/ }).isChecked())
    await page.getByLabel('Amount in XLM').fill('9')
    await page.getByText(/You pay about .* and your 3 XLM/).waitFor()
    await shot(page, `${kind}-7-they-receive`)
    swapped = null
    await page.getByRole('button', { name: /^Review payment/ }).click()
    for (let i = 0; i < 40 && !swapped; i++) await page.waitForTimeout(100)
    assert.equal(swapped.type, 'swap')
    assert.deepEqual([swapped.from, swapped.to], ['USDC', 'XLM'])
    assert.ok(Number(swapped.minOut) >= 6 && Number(swapped.amount) < 2.7, 'just enough for the 6 XLM missing')
    // It reads as the send it is, and says there are two steps.
    await page.getByRole('heading', { name: 'Send 9 XLM' }).waitFor()
    await page.getByText(/Step 1 of 2: this turns/).waitFor()
    await shot(page, `${kind}-8-send-review`)
    step(`${kind}: a new Stellar address can be opened with XLM`)

    await page.goto('/app/receive')
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: function (t) { window.copied = t; return Promise.resolve() } }, configurable: true })`)
    await page.getByRole('button', { name: 'Copy Stellar address' }).click()
    assert.equal(await page.evaluate(() => (window as any).copied), WALLET)
    await page.getByText('Copied', { exact: true }).waitFor()
    await shot(page, `${kind}-9-addresses`)
    step(`${kind}: addresses are copied from Receive`)

    // Every other place an amount is typed starts in naira, and says what it is in the coin.
    for (const [path, name] of [['/app/pay?mode=many', 'many'], ['/app/split', 'split'], ['/app/requests', 'request'], ['/app/recurring?tab=schedules', 'schedule'], ['/app/recurring', 'rules'], ['/app/pay?mode=link', 'link'], ['/app/security', 'limits']] as const) {
      await page.goto(path)
      if (name === 'many') await page.getByRole('button', { name: /Several/ }).or(page.getByRole('tab', { name: /Several/ })).first().click().catch(async (e) => (await shot(page, `${kind}-stuck`), Promise.reject(e)))
      const box = page.getByLabel(/in naira$/i).first()
      await box.waitFor({ state: 'attached' }).catch(async (e) => (await shot(page, `${kind}-${name}-stuck`), Promise.reject(e)))
      await box.scrollIntoViewIfNeeded()
      await box.fill('15000')
      await page.getByText('= 10 USDC').first().waitFor()
      await shot(page, `${kind}-5-${name}`)
    }
    step(`${kind}: splits, requests, schedules, rules, links and limits are typed in naira`)
    await ctx.close()
  }
  if (!process.env.ONLY || process.env.ONLY === 'phone') await run('phone', { width: 390, height: 844 })
  if (!process.env.ONLY || process.env.ONLY === 'computer') await run('computer', { width: 1280, height: 900 })
  console.log('all good')
} finally {
  await browser.close()
}
