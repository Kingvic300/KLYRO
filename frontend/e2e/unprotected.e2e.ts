/**
 * Money at risk on Home, and the console's Problems tab, at phone and computer size. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/unprotected.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-unprotected-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const GUARDIAN = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
const APP = { id: 'app_test', name: 'Shop', origins: [], keyPrefix: 'klyro_live_x', webhookUrl: null, settlementAddress: WALLET, feePaidBy: 'merchant', readKeyPrefix: null, createdAt: new Date().toISOString() }

function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === '/v1/email-recovery') return { enabled: true, guardian: GUARDIAN }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: { guardians: [GUARDIAN], threshold: 1, timelockSecs: 172_800 }, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '3' }, wasmHash: null }
  if (path === '/v1/evm/wallet/config') return { enabled: true, networks: [{ id: 'base', name: 'Base', chainId: 8453, native: 'ETH', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', explorer: 'https://basescan.org' }] }
  if (path.endsWith('/evm')) return { address: `0x${'1'.repeat(40)}`, networks: [{ id: 'base', name: 'Base', deployed: true, recovery: null, balances: { USDC: '12', ETH: '0' } }] }
  if (path.endsWith('/recovery-code')) return { code: null }
  if (path.endsWith('/btc')) return { enabled: true, address: 'bc1qtest', sats: 10_000, pendingSats: 0 }
  if (path.endsWith('/gno')) return { address: null }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/prices') return { stellar: { usd: 0.2 }, 'usd-coin': { usd: 1 }, bitcoin: { usd: 100_000 } }
  if (path === '/v1/market/ngn') return { rate: 1400, source: 'test' }
  if (path.endsWith('/apps')) return { items: [APP], pricing: { paymentFeeBps: 50 } }
  if (path.endsWith('/developer') || path.endsWith('/developer/access')) return { access: 'approved', approved: true, status: 'approved' }
  if (path.endsWith('/developer/billing')) return { pricing: { paymentFeeBps: 50, nairaInFeeBps: 50, nairaOutFeeBps: 50 }, apps: [{ id: APP.id, name: APP.name, callsThisMonth: 1, transactionsThisMonth: 1 }] }
  if (path.endsWith('/usage')) return { days: [], month: { calls: 0, transactions: 0, paymentVolumeUsd: 0, estimateUsd: 0 }, pricing: { paymentFeeBps: 50 } }
  if (path.endsWith('/problems')) return { unpaidPayouts: { ids: ['cso_DQcvVKx9Skw', 'cso_7nery_KVVFk', 'cso_Ax532vD0k0I'], lastAt: new Date().toISOString() }, failures: [{ method: 'POST', path: '/naira/payouts/quote', status: 400, code: 'below_minimum', reason: 'Too small: a payout is at least ₦100 after fees.', count: 5, lastAt: new Date().toISOString() }] }
  if (process.env.DEBUG) console.log('[no answer]', path)
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  await Promise.all(
    ([['phone', 360, 780], ['computer', 1366, 800]] as const).map(async ([size, width, height]) => {
      const ctx = await browser.newContext({ baseURL: WEB, viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block' })
      await ctx.route('http://klyro.test/**', (r) => {
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
        if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
        const json = answer(new URL(r.request().url()).pathname)
        return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
      })
      await ctx.addInitScript((wallet) => {
        sessionStorage.setItem('klyro.session', '1')
        localStorage.setItem('klyro.tour.done', '1')
        localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
        localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
        localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
      }, WALLET)
      const page = await ctx.newPage()
      page.setDefaultTimeout(30_000)
      page.on('pageerror', (e) => console.log('[pageerror]', e.message))
      const shot = async (name: string) => {
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(SHOTS, `${name}-${size}.png`), fullPage: true })
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: wider than the screen`)
      }
      await page.goto('/console/apps/app_test/problems')
      await page.getByText('Opening a payout does not pay it').waitFor().catch(async (e) => (await shot('problems-failed'), Promise.reject(e)))
      await page.getByText('Too small: a payout is at least ₦100 after fees.').waitFor()
      await shot('problems')

      await page.goto('/app')
      // 12 USDC on Base and 0.0001 BTC: 22 dollars at 1,400. The 5 USDC on Stellar has a guardian.
      await page.getByText('₦30,800 is not protected').waitFor().catch(async (e) => (await shot('home-failed'), Promise.reject(e)))
      await page.getByText(/your money on Base and Bitcoin/).waitFor()
      await shot('home')
      assert.equal(await page.getByRole('link', { name: 'Protect my money' }).getAttribute('href'), '/app/security/recovery')
      await page.getByRole('button', { name: 'Not now' }).click()
      assert.equal(await page.getByText('is not protected').count(), 0)
      await page.reload()
      await page.getByText('Recent', { exact: true }).first().waitFor()
      await page.waitForTimeout(1500)
      assert.equal(await page.getByText('is not protected').count(), 0, 'put away for a week')
      console.log('ok  ', size)
      await ctx.close()
    }),
  )
} finally {
  await browser.close()
}
