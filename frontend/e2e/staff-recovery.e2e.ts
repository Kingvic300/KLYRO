/**
 * Lost the phone and the email, in a real browser with a stand-in API and virtual passkeys: the new phone gets a code,
 * and an owner of Klyro makes a staff passkey in the admin app and approves with it. What the admin app signs is checked
 * by the server's own code.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   VITE_KLYRO_API=http://klyro.test KLYRO_ADMIN_PORT=5191 npm run dev -w admin      (another)
 *   npx tsx frontend/e2e/staff-recovery.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type BrowserContext } from 'playwright-core'
import { verifyAssertion } from '../../backend/src/service/auth/webauthn'
import { b64url, decodeB64, sha256 } from '../../backend/src/utils/encoding'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const ADMIN = process.env.ADMIN ?? 'http://localhost:5191'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-staff-recovery-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const CODE = 'ABCD-2345'
const CHALLENGE = b64url(sha256('exactly this account and phone'))
const step = (s: string) => console.log('ok  ', s)
let line = ''
let started: any = null
let approved: any = null
let helped: any = null

const account = () => ({ wallet: WALLET, name: 'ada', createdAt: '2026-11-01T10:00:00Z', locked: false, guarded: true, guardian: true, email: 'a•••@example.com', code: { halves: true, btc: true, gno: false, sui: true }, guardians: 1, threshold: 1, waitHours: 48, pending: approved ? { approvals: 1, readyAt: new Date(Date.now() + 172_800_000).toISOString() } : null, recovery: null })
function answer(path: string, body: any): [number, unknown] {
  if (path === '/v1/email-recovery') return [200, { enabled: true, guardian: 'G' }]
  if (path === '/v1/email-recovery/help') return (helped = body), [200, { code: CODE, expiresIn: 259_200 }]
  if (path.startsWith('/v1/wallet/recovery/')) return [200, { wallet: WALLET, starknet: null, pending: null, networks: { stellar: { guardians: ['G'], threshold: 1, timelockSecs: 172_800, newKey: null, approvals: [], executableAt: 0 }, starknet: null } }]
  if (path === '/v1/admin/me') return [200, { staff: true, email: 'boss@klyro.test', role: 'owner' }]
  if (path === '/v1/admin/catalog') return [200, { resources: [] }]
  if (path === '/v1/admin/recovery-passkey') return [200, { ready: !!line }]
  if (path === '/v1/admin/recoveries') return [200, { enabled: true, items: [account()] }]
  if (path.endsWith('/approve/start')) return (started = body), [200, { id: 'approval-1', challenge: CHALLENGE, credentialId: line.split(':')[1], waitHours: 48, threshold: 1, deviceKey: `04${'ab'.repeat(64)}` }]
  if (path.endsWith('/approve')) return (approved = body), [200, { ok: true, readyAt: null }]
  return [404, { error: 'not in this test' }]
}
const open = async (ctx: BrowserContext) => {
  await ctx.route('http://klyro.test/**', async (r) => {
    const q = r.request()
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const [status, json] = answer(new URL(q.url()).pathname, q.postData() ? q.postDataJSON() : null)
    return r.fulfill({ status, headers, json })
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  return page
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  const phone = await open(await browser.newContext({ baseURL: WEB, viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', serviceWorkers: 'block' }))
  await phone.goto('/recover-wallet')
  await phone.getByText('No email', { exact: true }).click()
  const tab = await phone.getByText('No email', { exact: true }).boundingBox()
  assert.ok(tab && tab.x + tab.width <= 340, 'the tabs run off the phone')
  await phone.getByLabel('Your wallet').fill(WALLET)
  await phone.screenshot({ path: join(SHOTS, '1-phone-ask.png'), fullPage: true })
  await phone.getByRole('button', { name: 'Set up this device and start' }).click()
  await phone.getByText('1. Give Klyro this code').waitFor()
  await phone.getByText(CODE).first().waitFor()
  assert.equal(helped.wallet, WALLET)
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'wider than the phone')
  await phone.screenshot({ path: join(SHOTS, '2-phone-code.png'), fullPage: true })
  step('the new phone gets a code to give Klyro')

  const ctx = await browser.newContext({ baseURL: ADMIN, viewport: { width: 1280, height: 900 } })
  const admin = await open(ctx)
  await admin.addInitScript(() => localStorage.setItem('klyro.admin.session', JSON.stringify({ token: 't', email: 'boss@klyro.test', until: Date.now() + 1e9 })))
  await admin.goto('/recover')
  await admin.getByRole('button', { name: 'Make my passkey' }).click()
  line = await admin.locator('code').innerText()
  assert.match(line, /^boss@klyro\.test:[\w-]+:[\w-]{87}$/)
  await admin.screenshot({ path: join(SHOTS, '3-admin-passkey.png'), fullPage: true })
  step('an owner makes a passkey, which counts only once its line is on the server')

  await admin.reload()
  await admin.getByLabel('Email, Klyro ID or account address').fill('ada')
  await admin.getByRole('button', { name: 'Find account' }).click()
  await admin.getByRole('button', { name: 'Lost email too' }).click()
  await admin.getByLabel('Code on their new phone').fill(CODE)
  await admin.getByLabel(/How you know/).fill('Video call, named their last three payments')
  await admin.screenshot({ path: join(SHOTS, '4-admin-approve.png'), fullPage: true })
  await admin.getByRole('button', { name: 'Approve this phone' }).click()
  await admin.getByText(/Let a new phone open ada@klyro/).waitFor()
  await admin.screenshot({ path: join(SHOTS, '5-admin-confirm.png') })
  assert.equal(approved, null)
  await admin.getByRole('button', { name: 'Use my passkey' }).click()
  await admin.getByText('Approved. The wait has started.').waitFor()
  assert.equal(started.code, CODE)
  const a = approved.assertion
  const [, credentialId, publicKey] = line.split(':')
  assert.equal(a.credentialId, credentialId)
  const r = verifyAssertion({ credentialId: a.credentialId, authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON), signature: decodeB64(a.signature) }, { publicKey: decodeB64(publicKey!), challenge: decodeB64(CHALLENGE), origins: [ADMIN], rpId: 'localhost', storedSignCount: 0 })
  assert.deepEqual([r.ok, 'reason' in r ? r.reason : null], [true, null])
  step('the owner approves that phone with it, and the server accepts the signature')
} catch (e) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(SHOTS, `failed-${new URL(p.url()).port}.png`), fullPage: true }).catch(() => {})
  throw e
} finally {
  await browser.close()
}
