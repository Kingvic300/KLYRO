/**
 * Sending more XLM than is held: a swap, then the send, each approved on a phone. Checks that the two
 * windows say which step they are, that nothing claims to be sent after the first, and that the last
 * one closes. In a real browser with a stand-in API; nothing real is sent.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/send-two-steps.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-two-steps-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const TO = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'

let prepared: string[] = []
let polls = 0
const state = { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '0.2' }, wasmHash: null }
const risk = { level: 'warn', code: 'new', title: 'This creates the account', explain: 'Check the address.' }

function answer(path: string, method: string, body: { action?: { type: string } } | null): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path.endsWith('/state')) return state
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/ngn') return { rate: 1473, source: 'linq' }
  if (path === '/v1/market/prices') return { stellar: { usd: 0.11 }, 'usd-coin': { usd: 1 } }
  if (/swap\/quote/.test(path)) return { from: 'USDC', to: 'XLM', amount: '0.55', out: '5', minOut: '4.95', deadline: Math.floor(Date.now() / 1000) + 600 }
  if (path === '/v1/stellar/prepare') {
    const kind = body!.action!.type
    prepared.push(kind)
    const swap = kind === 'swap'
    return { id: `p_${kind}`, payload: 'AAAA', blocked: false, preview: { kind, title: swap ? 'Swap USDC for XLM' : 'Send 5 XLM', summary: 'x', network: 'mainnet', effects: swap ? [] : [{ asset: 'XLM', delta: '-5', counterparty: TO }], risks: swap ? [] : [risk], fee: null, feePaidBy: 'Klyro' } }
  }
  if (path.endsWith('/approvals')) return method === 'POST' ? ((polls = 0), { id: 'ap1', expiresAt: new Date(Date.now() + 6e5).toISOString() }) : { items: [] }
  if (path.endsWith('/approvals/ap1')) return ++polls < 2 ? { id: 'ap1', status: 'pending' } : { id: 'ap1', status: 'approved', result: { hash: 'ab'.repeat(32), ledger: 123, feeStroops: '100', explorer: 'https://stellar.expert', receipt: '/r', outcome: null } }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
for (const [kind, viewport] of [['phone', { width: 390, height: 844 }], ['computer', { width: 1400, height: 900 }]] as const) {
  prepared = []
  const ctx = await browser.newContext({ baseURL: WEB, viewport, serviceWorkers: 'block' })
  await ctx.route('http://klyro.test/**', (r) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const j = answer(new URL(r.request().url()).pathname, r.request().method(), r.request().postDataJSON())
    return r.fulfill({ status: j ? 200 : 404, headers, json: j ?? { error: 'no' } })
  })
  await ctx.addInitScript((address) => {
    sessionStorage.setItem('klyro.session', '1')
    localStorage.setItem('klyro.tour.done', '1')
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 36e5, address }))
    const old = '1'.repeat(32)
    localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: old, bump: 255, vault: old, createdAt: 1 }, stellar: { address, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    // No passkeys in this browser, so the phone approves.
    Object.defineProperty(window, 'PublicKeyCredential', { value: undefined })
  }, WALLET)
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${kind}-${name}.png`) })

  await page.goto(`/app/pay?to=${TO}&asset=XLM&amount=5`)
  await page.getByRole('button', { name: /^Review payment/ }).click()
  const sheet = page.getByRole('dialog', { name: 'Review' })
  await sheet.getByText('Step 1 of 2').waitFor()
  await sheet.getByRole('heading', { name: 'Get your XLM ready' }).waitFor()
  await page.waitForTimeout(900)
  await shot('1-swap')
  await sheet.getByRole('button', { name: /on your phone/ }).click()

  await sheet.getByText('Step 2 of 2: last one').waitFor()
  await page.getByText('It is not sent yet. Approve step 2 to send it.').waitFor()
  assert.equal(await page.getByText(/: confirmed/).count(), 0, 'step 1 must not look like the payment')
  await page.waitForTimeout(900)
  await shot('2-send')
  await sheet.getByRole('checkbox').check()
  await sheet.getByRole('button', { name: /on your phone/ }).click()

  const sent = page.getByRole('dialog', { name: 'Sent' })
  await sent.getByRole('button', { name: 'Done' }).click()
  await sent.waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('dialog').count(), 0)
  // React's dev mode runs each effect twice, so repeats are not counted.
  assert.deepEqual([...new Set(prepared)], ['swap', 'transfer'])
  await shot('3-closed')
  console.log(`ok  ${kind}: two labelled steps, then a window that closes`)
  await ctx.close()
}
await browser.close()
