/**
 * The recovery screens in a real browser at phone size, with a stand-in API and a virtual passkey: recovering with an
 * email code, opening money with a recovery code (and refusing a transaction that pays someone else), making a code, and
 * keeping half of it in a stand-in Google Drive.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/recovery.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { p256 } from '@noble/curves/nist.js'
import { chromium, type Page } from 'playwright-core'
import { encodeFunctionData, parseAbi, parseUnits, recoverAddress, type Address, type Hex } from 'viem'
import { entryPoint06Address, getUserOperationHash } from 'viem/account-abstraction'
import { btcAddressOf } from '../src/lib/btc'
import { evmOwnerOf, joinHalves, newCode, readCode, readHalf, seal, vaultId } from '../src/lib/recoveryKey'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-recovery-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const GUARDIAN = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
const SENDER = `0x${'1'.repeat(40)}` as Address
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address
const FRIEND = `0x${'2'.repeat(40)}` as Address
const THIEF = `0x${'9'.repeat(40)}` as Address
const step = (s: string) => console.log('ok  ', s)
const shot = async (p: Page, name: string) => {
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: wider than the screen`)
  await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

const secretCode = newCode()
const secret = readCode(secretCode)!
const btcKey = new Uint8Array(32).fill(7)
const ciphertext = await seal(secret, { v: 1, wallet: WALLET, evm: SENDER, btc: Buffer.from(btcKey).toString('hex'), gno: null })
const net = { id: 'base', name: 'Base', chainId: 8453, native: 'ETH', usdc: USDC, explorer: 'https://basescan.org' }
/** An operation shaped as the server's, paying `to`. */
function operation(to: Address) {
  const transfer = (a: Address, x: string) => ({ target: USDC, value: 0n, data: encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256) returns (bool)']), args: [a, parseUnits(x, 6)] }) })
  const callData = encodeFunctionData({ abi: parseAbi(['function executeBatch((address target, uint256 value, bytes data)[] calls)']), args: [[transfer(to, '11.95'), transfer(`0x${'3'.repeat(40)}`, '0.05')]] })
  const op = { sender: SENDER, nonce: 0n, initCode: '0x' as Hex, callData, callGasLimit: 1n, verificationGasLimit: 1n, preVerificationGas: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, paymasterAndData: `0x${'5'.repeat(42)}` as Hex, signature: '0x' as Hex }
  return { op: Object.fromEntries(Object.entries(op).map(([k, v]) => [k, String(v)])), challenge: getUserOperationHash({ chainId: 8453, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: op }) }
}

let mailed = false
let guardianAsked: any = null
let payTo: Address = THIEF
let device = ''
let submitted: { signature: Hex } | null = null
let savedVault: Record<string, unknown> | null = null
let halfAsked: any = null
let hash: Hex = '0x'
let googleOn = false
let googleSays = 'yes'
const files = new Map<string, any>()
let fileNo = 0
const full = (k: string) => Buffer.from(p256.Point.fromHex(Buffer.from(k, 'base64').toString('hex')).toBytes(false)).toString('base64')
const state = () => ({ address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '3' }, wasmHash: null })

function answer(method: string, path: string, body: any): [number, unknown] {
  if (path === '/v1/email-recovery') return [200, { enabled: true, guardian: GUARDIAN }]
  if (path === '/v1/email-recovery/start') return (device = body.publicKey), [200, { id: 'request-1' }]
  if (path === '/v1/email-recovery/verify') return body.code === '123456' ? [200, { wallet: WALLET }] : [400, { error: 'Wrong or expired code. Check the email, or ask for a new code.', code: 'invalid_code' }]
  if (path.startsWith('/v1/wallet/recovery/')) return [200, { wallet: WALLET, starknet: null, pending: null, networks: { stellar: { guardians: ['G'], threshold: 1, timelockSecs: 172800, newKey: full(device), approvals: ['G'], executableAt: Math.floor(Date.now() / 1000) - 5 }, starknet: null } }]
  if (path === '/v1/evm/wallet/config') return [200, { enabled: true, networks: [net] }]
  if (path === '/v1/recovery-code/config') return [200, { google: googleOn ? 'test-1.apps.googleusercontent.com' : null }]
  if (path === '/v1/recovery-code/half') return (halfAsked = body), [200, { half: savedVault!.klyroHalf }]
  if (path === '/v1/recovery-code/open') {
    if (body.id === vaultId(secret)) return [200, { wallet: WALLET, ciphertext, evm: { address: SENDER, networks: [{ id: 'base', name: 'Base', covered: true, inSync: false, balances: { USDC: '12', ETH: '0' } }] } }]
    return savedVault && body.id === savedVault.id ? [200, { wallet: WALLET, ciphertext: savedVault.ciphertext, evm: { address: null, networks: [] } }] : [404, { error: 'No wallet uses that recovery code. Check it for typing mistakes.' }]
  }
  if (path === '/v1/recovery-code/btc/info') return [200, { address: btcAddressOf(btcKey), utxos: [{ txid: 'ab'.repeat(32), vout: 0, value: 250_000, confirmed: true }], fees: { fast: 5, normal: 3, slow: 1, min: 1 } }]
  if (path === '/v1/recovery-code/evm/prepare') {
    const o = operation(payTo)
    hash = o.challenge
    return [200, { id: 'p1', ...o, blocked: false, request: { to: FRIEND, asset: 'USDC', amount: '11.95' }, preview: { title: 'Move 11.95 USDC', summary: '', risks: [], fee: { amount: '0.05', asset: 'USDC', usd: 0.05 } } }]
  }
  if (path === '/v1/recovery-code/evm/submit') return (submitted = body), [200, { hash: '0x1', explorer: 'https://basescan.org/tx/0x1' }]
  if (path.endsWith('/recovery-code')) {
    if (method === 'PUT') savedVault = body
    return [200, { code: savedVault ? { evmOwner: savedVault.evmOwner, btc: savedVault.btc, gno: savedVault.gno, halves: !!savedVault.klyroHalf, sui: savedVault.suiOwner, createdAt: new Date().toISOString() } : null }]
  }
  if (path.endsWith('/email/start')) return [200, { sent: true, to: body.email }]
  if (path.endsWith('/email/verify')) return body.code === '654321' ? ((mailed = true), [200, { verified: true, email: 'v@example.com' }]) : [400, { error: 'Wrong or expired code.', code: 'invalid_code' }]
  if (method === 'POST' && path.endsWith('/email-recovery')) return mailed ? [200, { guardian: GUARDIAN, email: 'v•••@example.com' }] : [400, { error: 'Add and verify an email first.', code: 'email_needed' }]
  if (path === '/v1/stellar/prepare') return (guardianAsked = body), [400, { error: 'Stopped here by the test' }]
  if (path.endsWith('/email-recovery')) return [200, { enabled: true, guardian: GUARDIAN, on: false, email: null, verifiedEmail: mailed ? 'v•••@example.com' : null }]
  if (path.endsWith('/evm')) return [200, { address: SENDER, networks: [{ id: 'base', name: 'Base', deployed: true, recovery: null, balances: { USDC: '12', ETH: '0' } }] }]
  if (path.endsWith('/btc') || path.endsWith('/gno')) return [200, { address: null }]
  if (path === '/v1/stellar/auth/challenge') return [200, { id: 'c1', nonce: 'e2e-nonce' }]
  if (path === '/v1/stellar/auth/verify') return [200, { token: 't' }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'testnet', tokens: [] }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, state()]
  if (process.env.DEBUG) console.log('[no answer]', method, path)
  return [404, { error: 'not in this test' }]
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', serviceWorkers: 'block' })
  await ctx.route('http://klyro.test/**', async (r) => {
    const q = r.request()
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const [status, json] = answer(q.method(), new URL(q.url()).pathname, q.postData() ? q.postDataJSON() : null)
    return r.fulfill({ status, headers, json })
  })
  // Google: signing in goes straight back to our page, and the folder is a map.
  await ctx.route('https://accounts.google.com/**', (r) => {
    const q = new URL(r.request().url()).searchParams
    assert.equal(q.get('scope'), 'https://www.googleapis.com/auth/drive.appdata')
    const say = googleSays === 'yes' ? { access_token: 'google-key', scope: q.get('scope')! } : { error: 'access_denied' }
    return r.fulfill({ status: 302, headers: { location: `${q.get('redirect_uri')}#${new URLSearchParams({ ...say, state: q.get('state')! })}` } })
  })
  await ctx.route('https://www.googleapis.com/**', async (r) => {
    const q = r.request()
    const url = new URL(q.url())
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization', 'access-control-allow-methods': '*' }
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    assert.equal(await q.headerValue('authorization'), 'Bearer google-key')
    if (q.method() === 'POST') {
      const [meta, body] = [...q.postData()!.matchAll(/^\{.*\}$/gm)].map((m) => JSON.parse(m[0]))
      assert.deepEqual(meta.parents, ['appDataFolder'])
      const id = `f${++fileNo}`
      files.set(id, { name: meta.name, body })
      return r.fulfill({ status: 200, headers, json: { id } })
    }
    const id = url.pathname.split('/files/')[1]
    if (q.method() === 'DELETE') return files.delete(id!), r.fulfill({ status: 204, headers })
    if (id) return r.fulfill({ status: 200, headers, json: files.get(id).body })
    assert.equal(url.searchParams.get('spaces'), 'appDataFolder')
    return r.fulfill({ status: 200, headers, json: { files: [...files].filter(([, f]) => url.searchParams.get('q')!.includes(f.name)).reverse().map(([x]) => ({ id: x })) } })
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(60_000)
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text().slice(0, 300)))
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })

  // A link from support: the account and email are filled in, so there is one button to press.
  await page.goto(`/recover-wallet#w=${WALLET}&e=v%40example.com`)
  await page.getByText('Set up your fingerprint or face on this phone.').waitFor()
  assert.equal(await page.getByLabel('Your email').count(), 0)
  await shot(page, '0-link')
  await page.getByRole('button', { name: /send the code/ }).click()
  await page.getByLabel('Code from the email').waitFor()
  step('a link from support needs only a tap and the code')
  await page.goto('about:blank')
  await page.goto('/recover-wallet')
  await page.getByLabel('Your email').fill('v@example.com')
  await shot(page, '1-email')
  await page.getByRole('button', { name: /send the code/ }).click()
  await page.getByLabel('Code from the email').fill('000000')
  await page.getByRole('button', { name: 'Start recovery' }).click()
  await page.getByText(/Wrong or expired code/).first().waitFor()
  await page.getByLabel('Code from the email').fill('123456')
  await shot(page, '2-email-code')
  await page.getByRole('button', { name: 'Start recovery' }).click()
  await page.getByText('1 of 1 approval received.').waitFor()
  assert.equal(await page.getByRole('button', { name: /Finish and open/ }).isEnabled(), true)
  await shot(page, '3-email-wait')
  step('an emailed code starts a recovery, and it can be finished when the wait is over')

  await page.goto('/recover-code')
  await page.getByLabel('Recovery code or your half').fill(secretCode.slice(0, -1) + (secretCode.endsWith('7') ? '8' : '7'))
  await page.getByRole('button', { name: 'Open my money' }).click()
  await page.getByText(/^Check the code/).first().waitFor()
  await page.getByLabel('Recovery code or your half').fill(secretCode.toLowerCase())
  await page.getByRole('button', { name: 'Open my money' }).click()
  await page.getByText('12 USDC').waitFor()
  await page.getByText('0.0025 BTC').waitFor()
  await shot(page, '4-code-money')
  const move = async () => {
    await page.getByPlaceholder('0x… on Base').first().fill(FRIEND)
    await page.getByRole('button', { name: 'Review' }).first().click()
    await page.getByText('They receive').waitFor()
  }
  await move()
  await shot(page, '5-code-review')
  await page.getByRole('button', { name: 'Confirm' }).click()
  await page.getByText(/pays a different address or amount/).first().waitFor()
  assert.equal(submitted, null)
  step('a transaction that pays someone else is refused before it is signed')
  await page.getByRole('button', { name: 'Cancel' }).click()
  payTo = FRIEND
  await move()
  await page.getByRole('button', { name: 'Confirm' }).click()
  await page.getByText('Done').first().waitFor()
  assert.equal((await recoverAddress({ hash, signature: submitted!.signature })).toLowerCase(), evmOwnerOf(secret))
  step('the right one is signed by the code')
  await page.getByPlaceholder('bc1…').fill('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')
  await page.getByPlaceholder('bc1…').locator('xpath=ancestor::div[1]').getByRole('button', { name: 'Review' }).click()
  await page.getByText('Move all your Bitcoin').waitFor()
  await shot(page, '6-code-bitcoin')
  step('Bitcoin can be moved out')

  // A signed-in wallet whose passkey is the one made above.
  await page.evaluate((w) => {
    const rec = JSON.parse(localStorage.getItem('klyro.recovering')!).rec
    localStorage.removeItem('klyro.recovering')
    sessionStorage.setItem('klyro.session', '1')
    localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: rec, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: Date.now() }, stellar: { address: w, createdAt: Date.now() }, locked: false, unlockedAt: Date.now() }))
    localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 1e9, address: w }))
  }, WALLET)
  await page.goto('/app')
  // The first visit asks on a full screen. Put off, it stays away, and Home works.
  const ask = page.getByRole('dialog', { name: 'Protect your account' })
  await ask.waitFor()
  await shot(page, '6a-guardian-screen')
  await ask.getByRole('button', { name: 'Not now' }).click()
  await page.getByRole('button', { name: 'Skip' }).click()
  await page.reload()
  await page.getByText('Recent').first().waitFor({ state: 'attached' })
  await page.waitForTimeout(1500)
  assert.equal(await page.getByText('Lose your phone, keep your money').count(), 0)
  // A week later it is a card. Cards further down show once they are scrolled to.
  await page.evaluate(() => localStorage.setItem('klyro.guardian.later', '1'))
  await page.reload()
  await page.getByText('Protect your account').waitFor({ state: 'attached' })
  assert.equal(await ask.count(), 0)
  step('the guardian screen can be put off, and comes back later as a card')
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('klyro.guardian.')).forEach((k) => localStorage.removeItem(k)))
  await page.reload()
  await ask.getByRole('button', { name: 'Add Klyro as a guardian' }).click()
  await page.getByLabel('Your email').fill('v@example.com')
  await shot(page, '6b-guardian-card')
  await page.getByRole('button', { name: 'Send me a code' }).click()
  await page.getByLabel(/Code sent to/).fill('654321')
  await page.getByRole('button', { name: 'Confirm and add Klyro' }).click()
  for (let i = 0; i < 100 && !guardianAsked; i++) await page.waitForTimeout(100)
  assert.match(JSON.stringify(guardianAsked), /set_recovery/)
  assert.ok(JSON.stringify(guardianAsked).includes(GUARDIAN) && JSON.stringify(guardianAsked).includes('172800'))
  step('Home adds Klyro as a guardian: email, code, one approval')
  await page.goto('/app/security/recovery')
  await page.getByRole('button', { name: 'Protect these networks' }).waitFor()
  await shot(page, '7-security')
  await page.getByRole('button', { name: 'Protect these networks' }).click()
  await shot(page, '7b-two-halves')
  await page.getByRole('button', { name: 'Show my half' }).click()
  const mine = (await page.getByRole('list', { name: 'Your half of the recovery code' }).getByRole('listitem').allInnerTexts()).join('-')
  assert.ok(readHalf(mine) && !readCode(mine))
  await page.getByRole('button', { name: 'I have saved it' }).click()
  await page.getByLabel('Your half').fill(mine)
  await page.getByRole('button', { name: /^Save with/ }).click()
  await page.getByText(/Klyro guards the money below with you/).waitFor()
  await shot(page, '7c-guarded')
  assert.equal(evmOwnerOf(joinHalves(readHalf(mine)!, savedVault!.klyroHalf as string)), savedVault!.evmOwner)
  assert.ok(!JSON.stringify(savedVault).includes(Buffer.from(readHalf(mine)!).toString('hex')))
  await page.goto('/recover-code')
  await page.getByLabel('Recovery code or your half').fill(mine)
  await page.getByRole('button', { name: 'Open my money' }).click()
  await page.getByText('This code does not cover any money').waitFor()
  assert.equal(halfAsked.wallet, WALLET)
  step('kept in two halves: Klyro gets only its own, and both together open the wallet')

  await page.goto('/app/security/recovery')
  await page.getByRole('button', { name: 'Make a new code' }).click()
  await page.getByRole('radio', { name: /Keep the whole code/ }).click()
  await page.getByRole('button', { name: 'Show my code' }).click()
  const shown = (await page.getByRole('list', { name: 'Your recovery code' }).getByRole('listitem').allInnerTexts()).join('-')
  assert.ok(readCode(shown))
  await shot(page, '8-code-shown')
  await page.getByRole('button', { name: 'I have saved it' }).click()
  await page.getByLabel('Your recovery code').fill(shown)
  await page.getByRole('button', { name: /^Save with/ }).click()
  await page.getByText('Not covered yet').waitFor()
  assert.equal(savedVault!.evmOwner, evmOwnerOf(readCode(shown)!))
  assert.ok(!JSON.stringify(savedVault).includes(shown.replace(/-/g, '')) && !JSON.stringify(savedVault).includes(shown))
  await shot(page, '9-code-saved')
  step('a code is made, checked and saved, and the server never gets it')

  // Google Drive: the half goes there, older copies go only once the new code is saved, and it comes back on a new phone.
  googleOn = true
  files.set('old', { name: `klyro-half-${WALLET}.json`, body: { type: 'klyro-half', v: 1, wallet: WALLET, createdAt: new Date(0).toISOString(), half: mine } })
  files.set('other', { name: 'klyro-half-another.json', body: {} })
  await page.goto('/app/security/recovery')
  await page.getByRole('button', { name: 'Make a new code' }).click()
  await page.getByRole('button', { name: 'Show my half' }).click()
  const toDrive = page.getByRole('button', { name: 'Save my half to Google Drive' })
  await toDrive.waitFor()
  googleSays = 'no'
  await toDrive.click()
  await page.getByText('Google sign-in was cancelled.').first().waitFor()
  assert.equal(files.size, 2)
  googleSays = 'yes'
  await page.getByLabel(/Add a password/).check()
  await page.getByLabel('Backup password').fill('short')
  assert.equal(await toDrive.isEnabled(), false)
  await page.getByLabel('Backup password').fill('correct horse')
  await shot(page, '10-drive-save')
  const half = (await page.getByRole('list', { name: 'Your half of the recovery code' }).getByRole('listitem').allInnerTexts()).join('-')
  await toDrive.click()
  await page.getByText('Your half is in your Google Drive').first().waitFor()
  await shot(page, '11-drive-saved')
  assert.ok(files.has('old') && files.size === 3)
  assert.ok(!JSON.stringify([...files.values()]).includes(half))
  const before = savedVault
  await page.getByRole('button', { name: /^Finish with/ }).click()
  await page.getByText(/This device saved your half there/).waitFor()
  assert.notEqual(savedVault, before)
  assert.ok(!JSON.stringify(savedVault).includes(half))
  for (let i = 0; i < 50 && files.has('old'); i++) await page.waitForTimeout(100)
  assert.deepEqual([...files.keys()], ['other', 'f1'])
  await shot(page, '12-drive-on')
  step('half a code is kept in Google Drive behind a password, and the old copy goes only after the new code is saved')

  // A stale copy beside the right one, as a replacement that stopped halfway would leave.
  files.set('stale', { name: `klyro-half-${WALLET}.json`, body: { type: 'klyro-half', v: 1, wallet: WALLET, createdAt: new Date().toISOString(), half: mine } })
  await page.goto('/recover-code')
  await page.getByRole('button', { name: 'Get my half from Google Drive' }).click()
  await page.getByText(/Found your half/).waitFor()
  await shot(page, '13-drive-found')
  await page.getByLabel('Backup password').fill('correct horse')
  await page.getByRole('button', { name: 'Open my money' }).first().click()
  await page.getByText('This code does not cover any money').waitFor()
  step('on a new phone the half comes back from Google Drive and opens the wallet, past a stale copy')

  await page.goto('/app/security/recovery')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByRole('button', { name: 'Remove it' }).click()
  await page.getByText('Removed from that Google Drive').first().waitFor()
  assert.deepEqual([...files.keys()], ['other'])
  step('it can be removed from Google Drive, and nothing else there is touched')

  await page.evaluate(() => localStorage.clear())
  await page.goto('/recover-code')
  await page.getByRole('link', { name: /Get your Klyro account back/ }).click()
  await page.getByText('Open your other networks').waitFor()
  await shot(page, '14-lost-phone')
  step('with no account on the phone yet, Drive sends people to get that back first')
} catch (e) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(SHOTS, 'failed.png'), fullPage: true }).catch(() => {})
  throw e
} finally {
  await browser.close()
}
