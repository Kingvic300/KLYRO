/**
 * Address detection on Send, cashing out a coin from another network, and INJ, in a real browser at phone and computer size, with a
 * stand-in API. Nothing real is sent: it stops at the review.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/address-and-cashout.e2e.ts [folder for screenshots]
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
let opened: any = null
let cancelled = 0
let sentAmount = ''
/** The name the bank gives for the account. */
let holder = 'ADA OBI'

function answer(method: string, u: URL, body: any): [number, unknown] {
  const path = u.pathname
  if (path === '/v1/evm/wallet/config') return [200, { enabled: true, networks: [net('base', 'Base', 8453, 'ETH'), net('monad', 'Monad', 143, 'MON'), { ...net('injective', 'Injective', 1776, 'INJ'), toNative: false }] }]
  if (path.endsWith('/evm')) return [200, { address: MINE, networks: [{ id: 'base', name: 'Base', deployed: true, inSync: true, recovery: null, balances: { USDC: '12', ETH: '0.0123456789' } }, { id: 'monad', name: 'Monad', deployed: true, inSync: true, recovery: null, balances: { USDC: '0', MON: '3' } }, { id: 'injective', name: 'Injective', deployed: false, inSync: null, recovery: null, balances: { USDC: '0', INJ: '2' } }] }]
  if (path === '/v1/evm/wallet/prepare') {
    if (body.to !== MINE) sentAmount = body.amount
    return [200, { id: null, challenge: null, blocked: body.to === MINE, preview: { title: `Send ${body.amount} ETH`, summary: '', risks: [], effects: [], fee: { amount: FEE, asset: 'ETH', usd: 0.01 }, feePaidBy: 'you' } }]
  }
  if (path === '/v1/sui/config') return [200, { enabled: false }]
  if (path === '/v1/stellar/receive/options') return [200, { available: true, sources: [source('base', 'Base', 'ETH', 18), source('base', 'Base', 'USDC', 6), source('monad', 'Monad', 'MON', 18), source('btc', 'Bitcoin', 'BTC', 8)], feeBps: 30, flatUsdc: 0.09 }]
  if (path === '/v1/stellar/cashout/options') return [200, { enabled: true, banks: [{ name: 'OPay', code: '100004' }, { name: 'GTBank', code: '000013' }], rate: 1500, feeBps: 50, feeMinUsdc: 0.02 }]
  if (path.endsWith('/cashout/verify-bank')) return [200, { accountName: holder, bankName: 'OPay' }]
  if (path.endsWith('/cashout/any')) {
    if (body.from.asset === 'MON') return [400, { error: 'Too small: a payout is at least ₦100 after fees.', code: 'below_minimum' }]
    if (body.dry && body.from.asset === 'USDC') return [200, { quote: { expectedNgn: String(Math.floor((body.from.amount * 0.998 - 0.09) * 1492)), minNgn: String(Math.floor((body.from.amount * 0.99 - 0.09) * 1492)), rate: '1500', amountUsdc: '1', klyroFeeUsdc: '0.1', swapFeeUsdc: '0.1' } }]
    if (body.dry) return [200, { quote: { expectedNgn: '29000', minNgn: '28500', rate: '1500', amountUsdc: '19.33', klyroFeeUsdc: '0.1', swapFeeUsdc: '0.15' } }]
    opened = body
    return [200, { order: { id: 'cso_1', amountNgn: '29000', amountUsdc: '19.33', rate: '1500', bank: { name: 'OPay', code: '100004', accountLast4: '6789', accountName: 'ADA OBI' }, status: 'awaiting_deposit', from: body.from }, deposit: { chain: 'base', asset: body.from.asset, amount: body.from.amount, address: `0x${'d'.repeat(40)}`, memo: null, expiresAt: '2030-01-01T00:00:00Z' } }]
  }
  if (path.endsWith('/cashout/cso_1/cancel')) return (cancelled++, [200, { ok: true }])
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
  if (path === '/v1/stellar/onramp/options') return [200, { enabled: true, rate: 1500, feeBps: 100, minNgn: 1000, maxNgn: 2_000_000 }]
  if (path.endsWith('/onramp/customer')) return [200, { customer: { firstName: 'Ada', lastName: 'Obi', email: 'a@b.test', phone: '0', verified: true, bankName: null, accountLast4: null, bankAccountName: null, nameMatches: true } }]
  if (path.endsWith('/onramp')) return [200, { items: [] }]
  if (path.endsWith('/buy/options')) return [200, { enabled: true, minNgn: 1000, maxNgn: 2_000_000, destinations: [{ ...dest('injective', 'Injective', 'INJ'), decimals: 18, recipient: MINE }] }]
  if (path.endsWith('/buy/quote')) return body.amountNgn < 1900 ? [400, { error: 'That is too little to deliver on Injective. Buy at least ₦1,900.', code: 'below_minimum', minNgn: 1900 }] : [200, { amountNgn: body.amountNgn, rate: 1500, usdc: '1.26', fees: { klyroUsdc: '0.1', bridgeUsdc: '0.01' }, expectedOut: '0.22', minOut: '0.21', timeEstimateSecs: 780, to: { chain: 'injective', chainName: 'Injective', symbol: 'INJ', recipient: MINE } }]
  if (path.endsWith('/buy')) return [200, { items: [{ id: 'onr_1', stage: 'REFUNDED', amountNgn: '2093', usdc: '1.30345', payTo: { bank: 'b', accountNumber: '1', accountName: 'n' }, expiresAt: '2026-12-28T09:00:00Z', to: { chain: 'injective', chainName: 'Injective', symbol: 'INJ', recipient: MINE }, expectedOut: '0.24156', destTx: null, refund: { usdc: '1.30345', tx: 'ab'.repeat(32) }, note: null, createdAt: '2026-12-28T08:15:00Z' }] }]
  if (path.endsWith('/timeline')) return [200, { items: [] }]
  if (path.endsWith('/incoming')) return [200, { items: [{ asset: 'USDC', from: WALLET.replace(/^CAP/, 'CAQ'), amount: '1.3034500', at: '2026-12-28T08:16:53Z', tx: 'ab'.repeat(32) }] }]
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
    page.setDefaultTimeout(20_000)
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

    // Cash out: ETH held on Base, straight to a bank, with nothing about changing it to USDC first.
    await page.goto('/app/cash-out')
    await page.getByText('USDC on Stellar', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await page.getByRole('button', { name: /ETH/ }).click()
    await page.getByRole('button', { name: 'OPay' }).first().click()
    await page.getByLabel('Account number').fill('0123456789')
    await page.getByText('ADA OBI').waitFor()
    await page.getByRole('button', { name: /Max/ }).click()
    await page.getByText('About ₦29,000').waitFor()
    await page.getByText(/At least ₦28,500/).waitFor()
    await page.getByRole('button', { name: 'Continue to review' }).scrollIntoViewIfNeeded()
    await shot(page, `${kind}-6-cashout`)
    await page.getByRole('button', { name: 'Continue to review' }).click()
    await page.getByText(/About ₦29,000 goes to OPay ••6789/).waitFor()
    await page.getByRole('button', { name: 'Confirm' }).scrollIntoViewIfNeeded()
    await shot(page, `${kind}-7-cashout-review`)
    assert.deepEqual({ ...opened.from, amount: 0 }, { chain: 'base', asset: 'ETH', amount: 0, refundTo: MINE })
    assert.equal(sentAmount, opened.from.amount)
    const before = cancelled
    await page.getByRole('button', { name: 'Cancel' }).first().click()
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await page.getByRole('button', { name: /MON/ }).click()
    assert.equal(cancelled, before + 1)
    await page.getByRole('button', { name: /Max/ }).click()
    await page.getByText(/at least ₦100 after fees/).first().waitFor()
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await page.getByRole('button', { name: /INJ/ }).click()
    await page.getByText(/INJ can't go straight to a bank yet/).waitFor()
    await shot(page, `${kind}-7b-inj`)
    step(`${kind}: ETH on Base goes to a bank in one payment; what can't says so`)

    // Typed in naira: the Klyro balance pays while it can, then the dollars on Base do, and more than either says so.
    await page.goto('/app/cash-out')
    await page.getByRole('button', { name: 'OPay' }).first().click()
    await page.getByLabel('Account number').fill('0123456789')
    await page.getByText('ADA OBI').waitFor()
    const naira = page.getByLabel('Amount')
    await naira.fill('6000')
    await page.getByText('USDC on Stellar', { exact: true }).waitFor()
    await naira.fill('18000')
    await page.getByText(/enough in all, but on different networks/).waitFor()
    await shot(page, `${kind}-7d-parts`)
    await page.getByRole('button', { name: /^Use ₦/ }).click()
    const mostNaira = Number(await naira.inputValue())
    assert.ok(mostNaira > 16_000 && mostNaira < 17_500, `most ${mostNaira}`)
    await page.getByText('USDC on Base', { exact: true }).waitFor()
    await naira.fill('10000')
    await page.getByText('USDC on Base', { exact: true }).waitFor()
    await page.getByText(/Your Klyro balance is short, so this pays/).waitFor()
    await shot(page, `${kind}-7e-picked`)
    await page.getByRole('button', { name: 'Continue to review' }).click()
    const line = await page.getByText(/^At least ₦/).textContent()
    const atLeast = Number(line!.match(/₦([\d,]+)/)![1]!.replace(/,/g, ''))
    assert.ok(atLeast >= 10_000 && atLeast < 10_060, `at least ${atLeast}`)
    await shot(page, `${kind}-7f-sized`)
    await page.getByRole('button', { name: 'Continue to review' }).click()
    await page.getByText(/goes to OPay ••6789/).waitFor()
    assert.deepEqual({ ...opened.from, amount: 0 }, { chain: 'base', asset: 'USDC', amount: 0, refundTo: MINE })
    assert.ok(Number(opened.from.amount) > 6.7 && Number(opened.from.amount) < 7, opened.from.amount)
    await page.getByRole('button', { name: 'Cancel' }).first().click()
    await page.getByRole('button', { name: 'Change what pays' }).click()
    await page.getByRole('button', { name: 'Let Klyro choose' }).click()
    assert.equal(await naira.inputValue(), '10000')

    // Saved once, it is one tap next time; the name is still asked for, and a new one is pointed out.
    await page.getByRole('button', { name: 'Save on this device' }).click()
    await page.getByText('Saved accounts').waitFor()
    assert.equal(await page.getByLabel('Account number').count(), 0)
    await page.goto('/app/cash-out')
    const saved = page.getByRole('button', { name: /^ADA OBI OPay ••6789/ })
    await page.getByLabel('Account number').waitFor()
    await shot(page, `${kind}-7g-saved`)
    await saved.click()
    await page.getByText('ADA OBI', { exact: true }).nth(1).waitFor()
    assert.equal(await page.getByLabel('Account number').count(), 0)
    assert.equal(await page.getByRole('alert').count(), 0)
    holder = 'BOLA ADE'
    await page.goto('/app/cash-out?account=0123456789')
    await page.getByText(/The bank now gives a different name/).waitFor()
    await shot(page, `${kind}-7h-renamed`)
    holder = 'ADA OBI'
    await page.getByRole('button', { name: /^Remove ADA OBI/ }).click()
    await page.getByLabel('Account number').waitFor()
    assert.equal(await page.getByText('Saved accounts').count(), 0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await saved.waitFor()
    step(`${kind}: a saved bank account is one tap, still checked, and can be removed`)
    step(`${kind}: a cash-out typed in naira is paid by whichever dollars cover it`)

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
    step(`${kind}: held INJ is swapped, and has an inj1 address`)

    // Too little for INJ: a button enters the least that works, in place of an error.
    await page.goto('/app/buy')
    await page.getByRole('textbox', { name: /^Amount/ }).fill('500')
    await page.getByRole('button', { name: 'Use the minimum, ₦1,000' }).click()
    await page.getByRole('radio', { name: /INJ/ }).first().click()
    await page.getByRole('button', { name: 'Use the minimum, ₦1,900' }).waitFor()
    await shot(page, `${kind}-8-minimum`)
    await page.getByRole('button', { name: 'Use the minimum, ₦1,900' }).click()
    await page.getByText('≈ 0.22 INJ').waitFor()
    assert.equal(await page.getByRole('textbox', { name: /^Amount/ }).inputValue(), '1900')
    assert.equal(await page.getByText(/Use the minimum/).count(), 0)
    step(`${kind}: one tap enters the smallest amount`)

    // INJ that came as dollars: one row, and a receipt that says so.
    await page.goto('/app/history')
    await page.getByText('Bought with naira').first().waitFor()
    assert.equal(await page.getByText('Bought with naira').count(), 1)
    await page.getByText('Bought with naira').first().click()
    await page.getByText(/Klyro could not deliver the INJ, so all 1.30345 USDC/).waitFor()
    await page.waitForTimeout(1500)
    await shot(page, `${kind}-9-instead`)
    assert.equal(await page.getByLabel('Status').getByText('Failed').count(), 0)
    step(`${kind}: a purchase that came as USDC says so`)

    for (const at of ['/app', '/app/swap', '/app/tokens']) {
      await page.goto(at)
      await page.getByText('USDC').first().waitFor()
      assert.equal(await page.getByText('Move all to USDC').count(), 0, `${at} still offers it`)
    }
    step(`${kind}: nothing offers to move all to USDC`)

    if (kind === 'computer') {
      // A pop-up over a scrolled page: the menu stays where it was.
      // Without scroll anchoring: content still loading above would nudge the page by a pixel, which is not the pop-up's doing.
      await page.goto('/app/tokens')
      await page.locator('aside').first().waitFor()
      await page.evaluate("document.documentElement.style.overflowAnchor = 'none'; document.body.style.minHeight = '3000px'; document.querySelector('aside').parentElement.style.minHeight = '3000px'; scrollTo(0, 600)")
      const top = () => page.evaluate("[Math.round(document.querySelector('aside').getBoundingClientRect().top), Math.round(scrollY)].join()")
      const was = await top()
      assert.equal(was, '0,600')
      await page.evaluate("import('/src/lib/scrollLock.ts').then((m) => { window.unlock = m.lockScroll() })")
      assert.equal(await top(), was)
      await page.mouse.wheel(0, 400)
      await page.waitForTimeout(300)
      assert.equal(await top(), was)
      await page.evaluate('window.unlock()')
      await page.mouse.wheel(0, 400)
      await page.waitForFunction('scrollY > 600')
      step('computer: the menu stays put while a pop-up is open')
    }
    await ctx.close()
  }
  // ONLY=phone or ONLY=computer runs one, so the two can go side by side.
  if (process.env.ONLY !== 'computer') await run('phone', { width: 390, height: 844 })
  if (process.env.ONLY !== 'phone') await run('computer', { width: 1280, height: 900 })
} catch (e) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(SHOTS, 'failed.png') }).catch(() => {})
  throw e
} finally {
  await browser.close()
}
