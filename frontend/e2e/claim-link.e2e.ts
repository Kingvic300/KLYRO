/**
 * Opening a claim link on Sui: the open ticket, claiming to an address and to a wallet in the browser, and Already taken, cancelled
 * and cut-off links. Also the asset picker for whoever makes one, and a giveaway from both sides. Stand-in API; the claim itself is checked in the backend tests.
 *
 *   VITE_KLYRO_API=http://klyro.test npm run build -w frontend, then vite preview on WEB
 *   npx tsx frontend/e2e/claim-link.e2e.ts [folder for screenshots]     (ONLY=phone or ONLY=computer for one half)
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { p256 } from '@noble/curves/nist.js'
import { suiMultisig } from '@klyro/sdk/verify/sui'
import { evmLinkKey } from '@klyro/sdk/verify/evm'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-claim-shots'
mkdirSync(SHOTS, { recursive: true })
const SECRET = Buffer.alloc(32, 7).toString('base64')
const ADA = `0x${'ab'.repeat(32)}`
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const KEY = p256.getPublicKey(new Uint8Array(32).fill(5), true)
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const EVM_KEY = evmLinkKey(new Uint8Array(32).fill(9))
const EVM_HASH = `#e.${Buffer.alloc(32, 9).toString('base64url')}`
const METAMASK = `0x${'aB'.repeat(20)}`
const BASE = { network: 'base', networkName: 'Base', chainId: 8453, usdc: `0x${'4'.repeat(40)}`, owner: `0x${'1'.repeat(40)}` }
let evmClaimedTo = ''
const asked: Record<string, string>[] = []
let state = 'open'
let left = 7
let shareClaims = 0
let claimedTo = ''
let late = false

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const phone of process.env.ONLY ? [process.env.ONLY === 'phone'] : [true, false]) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', serviceWorkers: 'block' })
    await ctx.route((u) => u.protocol.startsWith('http') && u.origin !== new URL(WEB).origin, (r) => r.abort())
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const path = new URL(r.request().url()).pathname
      if (/^\/v1\/sui\/links\/0x[0-9a-f]{64}$/.test(path)) return r.fulfill({ headers, json: { state, asset: 'USDC', amount: '25', note: 'Happy birthday, enjoy it!', from: 'tolu@klyro' } })
      if (/^\/v1\/sui\/links\/0x[0-9a-f]{64}\/claim$/.test(path)) {
        claimedTo = (r.request().postDataJSON() as { to: string }).to
        // Someone else got there while this page was open.
        if (late) return r.fulfill({ status: 409, headers, json: { error: 'Someone already took this money. A link works only once.', code: 'claimed' } })
        return r.fulfill({ status: 422, headers, json: { error: 'Sui refused this claim. The money is still in the link: try again.', code: 'refused' } })
      }
      if (path === `/v1/evm/links/${EVM_KEY.address}`) return r.fulfill({ headers, json: { ...BASE, state, asset: 'native', symbol: 'ETH', amount: '0.01', note: 'For lunch', from: 'tolu@klyro' } })
      if (path === `/v1/evm/links/${EVM_KEY.address}/claim`) {
        evmClaimedTo = (r.request().postDataJSON() as { to: string }).to
        return r.fulfill({ status: 409, headers, json: { error: 'Someone already took this money. A link works only once.', code: 'claimed' } })
      }
      if (path === '/v1/evm/wallet/config') return r.fulfill({ headers, json: { enabled: true, networks: [{ id: 'base', name: 'Base', chainId: 8453, native: 'ETH', usdc: BASE.usdc, explorer: 'https://basescan.org' }, { id: 'monad', name: 'Monad', chainId: 143, native: 'MON', usdc: BASE.usdc, explorer: 'https://monadscan.com' }] } })
      if (path === `/v1/stellar/accounts/${WALLET}/evm`) return r.fulfill({ headers, json: { address: BASE.owner, networks: [{ id: 'base', name: 'Base', balances: { ETH: '0.2', USDC: '9' } }, { id: 'monad', name: 'Monad', balances: { MON: '111', USDC: '0' } }] } })
      if (path === `/v1/stellar/accounts/${WALLET}/evm/links`) {
        if (r.request().method() === 'GET') return r.fulfill({ headers, json: { items: [{ ...BASE, key: `0x${'e'.repeat(40)}`, asset: 'native', symbol: 'ETH', amount: '0.03', note: null, state: 'open', at: new Date().toISOString() }] } })
        asked.push(r.request().postDataJSON() as Record<string, string>)
        return r.fulfill({ headers, json: { id: 'e1', challenge: '0x00', op: {}, blocked: false, preview: { title: 'Make a 20 MON link', summary: 'The first person to open the link gets 20 MON on Monad. Fee: 0.2 MON.', risks: [], fee: { amount: '0.2', asset: 'MON', usd: 0.01 } } } })
      }
      if (path === `/v1/stellar/accounts/${WALLET}/state`)
        return r.fulfill({ headers, json: { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '20', XLM: '30' }, wasmHash: null } })
      if (path === '/v1/stellar/config') return r.fulfill({ headers, json: { enabled: true, network: 'mainnet', tokens: [] } })
      if (path === `/v1/stellar/accounts/${WALLET}/sui`) return r.fulfill({ headers, json: { network: 'mainnet', address: ADA, plan: { devices: [b64(suiMultisig([KEY]).devices[0]!)] }, members: [], balances: { USDC: '40', SUI: '3' }, earlier: [] } })
      if (path === `/v1/stellar/accounts/${WALLET}/sui/links`) {
        if (r.request().method() === 'GET') return r.fulfill({ headers, json: { items: [{ key: ADA, asset: 'SUI', amount: '2', note: 'Lunch', state: 'claimed', at: new Date().toISOString() }, { key: `0x${'cd'.repeat(32)}`, asset: 'USDC', amount: '4', note: null, state: 'open', at: new Date().toISOString() }] } })
        asked.push(r.request().postDataJSON() as Record<string, string>)
        return r.fulfill({ headers, json: { id: 'p1', challenge: 'AA', txBytes: 'AA', blocked: false, preview: { title: 'Put 1 SUI in a link', summary: 'The first person to open the link gets 1 SUI on Sui. Fee: 0.01 SUI.', effects: [{ asset: 'SUI', delta: '-1.01' }], risks: [] } } })
      }
      if (path === '/v1/stellar/giveaways/gift12345678') return r.fulfill({ headers, json: { state: left ? 'open' : 'claimed', asset: 'USDC', amount: '2', shares: 10, left, note: 'Happy new year!', from: 'tolu@klyro', expiresAt: 1_800_000_000 } })
      if (path === `/v1/stellar/accounts/${WALLET}/giveaways/gift12345678/claim`) {
        if (!shareClaims++) return r.fulfill({ status: 409, headers, json: { error: 'The sender does not have enough left for this right now. Ask them to top up, then try again.', code: 'giver_short' } })
        return r.fulfill({ headers, json: { amount: '2', asset: 'USDC', hash: 'ab'.repeat(32) } })
      }
      if (path === `/v1/stellar/accounts/${WALLET}/giveaways`) return r.fulfill({ headers, json: { items: [{ id: 'gift12345678', asset: 'USDC', share: '2', shares: 10, claimed: 3, total: '20', note: 'Happy new year!', sessionKey: 'G', state: 'open', endsAt: new Date().toISOString(), at: new Date().toISOString() }] } })
      if (path === '/v1/sui/config') return r.fulfill({ headers, json: { enabled: true, network: 'mainnet' } })
      if (path === '/v1/market/prices') return r.fulfill({ headers, json: { 'usd-coin': { usd: 1, usd_24h_change: 0 } } })
      if (path === '/v1/market/ngn') return r.fulfill({ headers, json: { rate: 1393, source: 'test' } })
      return r.fulfill({ status: 404, headers, json: { error: 'not in this test' } })
    })
    // A Sui wallet extension that follows the Wallet Standard.
    // Plain text, so the test runner doesn't rewrite it.
    await ctx.addInitScript(`{
      const wallet = { name: 'Phantom', icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=', chains: ['solana:mainnet', 'sui:mainnet'],
        features: { 'standard:connect': { connect: async () => ({ accounts: [{ address: 'So1anaAddress' }, { address: '${ADA}' }] }) } } }
      window.addEventListener('wallet-standard:app-ready', (e) => e.detail.register(wallet))
      window.addEventListener('eip6963:requestProvider', () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { info: { uuid: 'm', name: 'MetaMask', icon: wallet.icon }, provider: { request: async () => ['${METAMASK}'] } } })))
    }`)
    const errors: string[] = []
    const page = await ctx.newPage()
    page.setDefaultTimeout(8_000)
    page.on('pageerror', (e) => errors.push(e.message))
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `${n}-${phone ? 'phone' : 'computer'}.png`), fullPage: true })
    // A changed fragment alone does not reload the page.
    const open = async (hash: string) => {
      await page.goto('about:blank')
      await page.goto(`/claim#${hash}`)
    }
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll')

    state = 'open'
    late = false
    claimedTo = ''
    await open(`$${SECRET}`)
    await page.getByRole('heading', { name: 'tolu@klyro sent you money' }).waitFor({ timeout: 15_000 })
    await page.getByText('Works once.', { exact: false }).waitFor()
    await fits()
    await shot('open')
    await page.getByRole('button', { name: 'I have a wallet already' }).click()
    await page.getByRole('button', { name: 'Claim to Phantom' }).waitFor()
    await fits()
    await shot('wallets')
    await page.getByLabel('Your Sui address').fill('0x2bfa97B33A84811ae79Afad9cE8F8920C7d32635')
    await page.getByRole('button', { name: 'Claim to this address' }).click()
    await page.getByRole('alert').getByText('Enter a Sui address').waitFor()
    assert.equal(claimedTo, '', 'an Ethereum address is never sent')
    // An error that may pass leaves the ticket there to try again.
    await page.getByRole('button', { name: 'Claim to Phantom' }).click()
    await page.getByRole('alert').getByText('Sui refused this claim').waitFor()
    assert.equal(claimedTo, ADA, 'the Sui account of the wallet, not its Solana one')
    // Someone was faster.
    late = true
    await page.getByRole('button', { name: 'Claim to Phantom' }).click()
    await page.getByRole('heading', { name: 'Already taken' }).waitFor()
    assert.equal(await page.getByRole('button', { name: /^Claim/ }).count(), 0, 'nothing left to press')
    await shot('taken')

    // Opened after it was taken, in the form some chat apps turn it into.
    state = 'claimed'
    await open(`%24${SECRET.replace(/=$/, '')}`)
    await page.getByRole('heading', { name: 'Already taken' }).waitFor()
    state = 'cancelled'
    await open(`$${SECRET}`)
    await page.getByRole('heading', { name: 'The sender cancelled this link' }).waitFor()
    await open('$abc')
    await page.getByRole('heading', { name: 'This link is incomplete' }).waitFor()
    await fits()
    // Claimed on this device before.
    await page.evaluate((id) => localStorage.setItem('klyro.claimed', JSON.stringify({ [id]: { amount: '25', asset: 'USDC', explorer: 'https://x.test' } })), SECRET.slice(0, 12))
    await open(`$${SECRET}`)
    await page.getByRole('heading', { name: 'You claimed this' }).waitFor()
    await shot('mine')
    // On Base: the network is named, and an Ethereum-style wallet in the browser can take it.
    state = 'open'
    evmClaimedTo = ''
    await open(EVM_HASH.slice(1))
    await page.getByText('ETH on Base', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'I have a wallet already' }).click()
    await page.getByLabel('Your Base address').fill(ADA)
    await page.getByRole('button', { name: 'Claim to this address' }).click()
    await page.getByRole('alert').getByText('Enter a Base address').waitFor()
    assert.equal(evmClaimedTo, '', 'a Sui address is never sent')
    await fits()
    await shot('evm-wallets')
    await page.getByRole('button', { name: 'Claim to MetaMask' }).click()
    await page.getByRole('heading', { name: 'Already taken' }).waitFor()
    assert.equal(evmClaimedTo, METAMASK)
    // Whoever makes one picks the asset, and sees the fee before approving.
    await page.evaluate(([wallet, publicKey]) => {
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
      const passkey = { kind: 'webauthn', credentialId: 'AAAA', publicKey, publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }
      localStorage.setItem('klyro.v1', JSON.stringify({ amountUnit: 'asset', account: { passkey, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    }, [WALLET, b64(KEY)] as const)
    await page.goto('/app/pay?mode=link')
    const sui = page.getByRole('radio', { name: /SUI\s*Sui, 3/ })
    await sui.click()
    await page.getByRole('radio', { name: /MON\s*Monad, 111/ }).waitFor()
    assert.equal(await page.getByRole('radio').count(), 8)
    await page.getByRole('button', { name: 'Cancel the 0.03 ETH link' }).waitFor()
    await page.getByText("This link doesn't expire", { exact: false }).waitFor()
    await page.getByLabel('Amount in SUI').fill('5')
    await page.getByText('That is more than your balance.').waitFor()
    await page.getByLabel('Amount in SUI').fill('1')
    await fits()
    await shot('make')
    // A link made on another device can be cancelled here, not shared: its key is not here.
    assert.equal(await page.getByRole('button', { name: 'Share', exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Cancel the 4 USDC link' }).waitFor()
    asked.length = 0
    await page.getByRole('button', { name: 'Create link' }).click()
    await page.getByText('Fee: 0.01 SUI', { exact: false }).waitFor()
    await shot('make-review')
    assert.equal(asked[0]!.asset, 'SUI')
    const kept = await page.evaluate(() => (JSON.parse(localStorage.getItem('klyro.v1')!) as { claimLinks: { key: string; secret: string }[] }).claimLinks[0]!)
    assert.equal(kept.key, asked[0]!.key, 'the secret is saved before the money goes in')
    assert.ok(!JSON.stringify(asked).includes(kept.secret), 'and never sent')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('radio', { name: /MON\s*Monad, 111/ }).click()
    await page.getByLabel('Amount in MON').fill('20')
    asked.length = 0
    await page.getByRole('button', { name: 'Create link' }).click()
    await page.getByText('Fee: 0.2 MON', { exact: false }).waitFor()
    assert.deepEqual([asked[0]!.network, asked[0]!.asset, asked[0]!.amount], ['monad', 'native', '20'])
    await fits()
    await shot('evm-review')
    // A giveaway: made for a group, then opened by someone with a wallet.
    await page.goto('/app/pay?mode=link&for=many')
    await page.getByLabel('Each person gets, in USDC').fill('3')
    await page.getByText('That is more than your balance.').waitFor()
    assert.ok(await page.getByRole('button', { name: 'Create giveaway' }).isDisabled())
    await page.getByRole('button', { name: '5 people', exact: true }).click()
    await page.getByText('₦20,895 (15 USDC)', { exact: true }).waitFor()
    assert.ok(await page.getByRole('button', { name: 'Create giveaway' }).isEnabled())
    await page.getByText('3 of 10 taken, open').waitFor()
    await page.getByRole('button', { name: 'Cancel the giveaway of 2 USDC each' }).waitFor()
    await fits()
    await shot('give')
    left = 7
    shareClaims = 0
    await page.goto('/claim?g=gift12345678')
    await page.getByRole('heading', { name: 'tolu@klyro is giving out money' }).waitFor()
    await page.getByText('7 of 10 shares left', { exact: false }).waitFor()
    await fits()
    await shot('give-open')
    await page.getByRole('button', { name: 'Claim 2 USDC' }).click()
    await page.getByRole('alert').getByText('Ask them to top up', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Claim 2 USDC' }).click()
    await page.getByText("It's yours").waitFor()
    await page.goto('/claim?g=gift12345678')
    await page.getByRole('heading', { name: 'You claimed this' }).waitFor()
    left = 0
    await page.evaluate(() => localStorage.removeItem('klyro.claimed'))
    await page.goto('/claim?g=gift12345678')
    await page.getByRole('heading', { name: 'All taken' }).waitFor()
    assert.deepEqual(errors, [])
    console.log(phone ? 'phone ok' : 'computer ok')
    await ctx.close()
  }
} finally {
  await browser.close()
}
