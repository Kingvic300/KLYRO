/**
 * Backup passkeys in a real browser at phone size, with a stand-in API and two virtual authenticators (this phone, and a security
 * key): the backup is made away from this phone, the Bitcoin key is copied for it, and with the backup alone the same wallet signs.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/backup-passkey.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import * as btcTx from '@scure/btc-signer'
import { chromium, type Page } from 'playwright-core'
import { btcAddressOf, btcKeyFromPrf } from '../src/lib/btc'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-backup-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const FRIEND = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
const step = (s: string) => console.log('ok  ', s)
const shot = async (p: Page, name: string) => {
  assert.ok(await p.evaluate('document.documentElement.scrollWidth <= innerWidth'), `${name}: wider than the screen`)
  await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

interface Dev { publicKey: string; credentialId: string; label: string; addedAt: string; lastUsedAt: null }
let devices: Dev[] = []
let btcAddress: string | null = null
let vault: any = null
let sentHex = ''
const net = { id: 'base', name: 'Base', chainId: 8453, native: 'ETH', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', explorer: 'https://basescan.org' }

function answer(method: string, path: string, body: any): [number, unknown] {
  if (path === '/v1/evm/wallet/config') return [200, { enabled: true, networks: [net] }]
  if (path.endsWith('/evm')) return [200, { address: `0x${'1'.repeat(40)}`, networks: [{ id: 'base', name: 'Base', deployed: true, inSync: devices.length < 2, recovery: null, balances: { USDC: '12', ETH: '0' } }] }]
  if (path === '/v1/sui/config') return [200, { enabled: true, network: 'mainnet' }]
  if (path.endsWith('/sui')) return [200, { network: 'mainnet', address: `0x${'a'.repeat(64)}`, plan: { devices: [], guardians: [], threshold: 2 }, members: [], balances: { SUI: '1', USDC: '0' }, earlier: [], keep: devices.length > 1 ? { address: `0x${'a'.repeat(64)}`, steps: 2, devices: [] } : null }]
  if (path.endsWith('/passkey-vaults')) {
    if (method === 'PUT') vault = { publicKey: body.forKey, ciphertext: body.ciphertext, savedBy: body.publicKey, btc: body.btc, gno: body.gno }
    return [200, { items: vault ? [vault] : [] }]
  }
  if (path.endsWith('/btc/send-info')) return [200, { address: btcAddress, utxos: [{ txid: 'ab'.repeat(32), vout: 0, value: 250_000, confirmed: true }], fees: { fast: 5, normal: 3, slow: 1, min: 1 } }]
  if (path.endsWith('/btc/broadcast')) return (sentHex = body.hex), [200, { txid: 'cd'.repeat(32) }]
  if (path.endsWith('/btc')) return [200, { enabled: true, address: btcAddress, sats: 250_000, pendingSats: 0, balanceKnown: true }]
  if (path.endsWith('/gno')) return [200, { address: null }]
  if (path === '/v1/stellar/auth/challenge') return [200, { id: 'c1', nonce: 'e2e-nonce' }]
  if (path === '/v1/stellar/auth/verify') return [200, { token: 't' }]
  if (path === '/v1/stellar/config') return [200, { enabled: true, network: 'testnet', tokens: [] }]
  if (path === `/v1/stellar/accounts/${WALLET}/state`) return [200, { address: WALLET, exists: true, passkeys: devices.map((d) => d.publicKey), devices, limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '5', XLM: '3' }, wasmHash: null }]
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
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  if (process.env.DEBUG) page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text().slice(0, 300)))
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const authenticator = async (transport: 'internal' | 'usb') =>
    (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport, hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true } } as never)).authenticatorId
  const phone = await authenticator('internal')
  /** The passkey an authenticator holds, as the app would know it. */
  const heldBy = async (authenticatorId: string, label: string, not = '') => {
    const credentials = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.filter((c) => Buffer.from(c.credentialId, 'base64').toString('base64url') !== not)
    assert.equal(credentials.length, 1, `${label} holds ${credentials.length} passkeys`)
    const spki = createPublicKey(createPrivateKey({ key: Buffer.from(credentials[0]!.privateKey, 'base64'), format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' })
    const raw = spki.subarray(-65)
    const short = Buffer.concat([Buffer.from([raw[64]! & 1 ? 3 : 2]), raw.subarray(1, 33)])
    const credentialId = Buffer.from(credentials[0]!.credentialId, 'base64').toString('base64url')
    return {
      device: { publicKey: raw.toString('base64'), credentialId, label, addedAt: new Date().toISOString(), lastUsedAt: null } as Dev,
      rec: { kind: 'webauthn', credentialId, publicKeySpki: spki.toString('base64'), publicKey: short.toString('base64'), rpId: 'localhost', label, createdAt: Date.now(), signCount: 0 },
    }
  }
  const signInAs = (rec: object) =>
    page.evaluate(`(() => {
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: ${JSON.stringify(rec)}, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: Date.now() }, stellar: { address: '${WALLET}', createdAt: Date.now() }, locked: false, unlockedAt: Date.now() }))
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 1e9, address: '${WALLET}' }))
    })()`)

  await page.goto('/')
  // This phone's passkey, and the Bitcoin wallet it makes.
  const prf = (await page.evaluate(`(async () => {
    const make = await navigator.credentials.create({ publicKey: { rp: { name: 'Klyro', id: 'localhost' }, user: { id: new Uint8Array(16), name: 'a', displayName: 'a' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, extensions: { prf: {} } } })
    const got = await navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: 'localhost', allowCredentials: [{ type: 'public-key', id: make.rawId }], userVerification: 'required', extensions: { prf: { eval: { first: new TextEncoder().encode('klyro/bitcoin/v1/prf-salt') } } } } })
    return [...new Uint8Array(got.getClientExtensionResults().prf.results.first)]
  })()`)) as number[]
  btcAddress = btcAddressOf(btcKeyFromPrf(new Uint8Array(prf)))
  const a = await heldBy(phone, 'My phone')
  devices = [a.device]
  await signInAs(a.rec)

  const key = await authenticator('usb')
  await page.goto('/app/security/devices')
  await page.getByText('Add a backup passkey').waitFor()
  await page.getByLabel('Name').first().fill('Old phone')
  await shot(page, '1-add')
  await page.getByRole('button', { name: 'Create and add it' }).click()
  for (let i = 0; i < 50 && !(await cdp.send('WebAuthn.getCredentials', { authenticatorId: key })).credentials.length; i++) await page.waitForTimeout(100)
  await heldBy(key, 'Old phone')
  await heldBy(phone, 'My phone')
  step('the backup is made on the other key, never where a passkey of the wallet already is')

  // Virtual authenticators answer "not mine" at once where a real one waits for a touch, which ends the prompt. So from here the
  // backup is a second passkey on the same one, each with its own secret.
  await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: key })
  await page.evaluate(`navigator.credentials.create({ publicKey: { rp: { name: 'Klyro', id: 'localhost' }, user: { id: new Uint8Array(16).fill(2), name: 'b', displayName: 'b' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, extensions: { prf: {} } } }).then(() => true)`)
  const b = await heldBy(phone, 'Old phone', a.device.credentialId)
  // The chain accepted it.
  devices = [a.device, b.device]
  await page.goto('/app/security/devices')
  await page.getByRole('button', { name: 'Add Old phone' }).waitFor()
  // Rows below the fold are not drawn until they are scrolled to.
  await page.getByRole('button', { name: 'Add Old phone' }).scrollIntoViewIfNeeded()
  await page.getByText('Your devices changed and are not up to date here').waitFor()
  await page.screenshot({ path: join(SHOTS, '2-networks.png') })
  await page.getByRole('button', { name: 'Add Old phone' }).click()
  await page.getByText(/Old phone can open Bitcoin|Not done/).first().waitFor()
  if (await page.getByText('Not done').count()) throw new Error(await page.getByText('Not done').first().locator('xpath=..').innerText())
  assert.ok(vault && vault.btc && !vault.gno)
  await page.screenshot({ path: join(SHOTS, '3-covered.png') })
  step('the Bitcoin key is locked for the backup and saved')

  // The first phone is lost.
  await cdp.send('WebAuthn.removeCredential', { authenticatorId: phone, credentialId: Buffer.from(a.device.credentialId, 'base64url').toString('base64') })
  await signInAs(b.rec)
  const send = async () => {
    await page.goto('/app/receive?net=btc')
    await page.getByRole('button', { name: /^Send/ }).first().click()
    await page.getByLabel('To address').fill(FRIEND)
    await page.getByLabel('Amount (BTC)').fill('0.001')
    await page.getByRole('button', { name: 'Review' }).click()
    await page.getByRole('button', { name: 'Confirm' }).click()
  }
  const kept = vault
  vault = null
  await send()
  await page.getByText(/cannot open your Bitcoin wallet yet/).waitFor()
  assert.equal(sentHex, '')
  step('without a copy the backup is refused, and told what to do')
  vault = kept
  await send()
  await page.getByText(/on its way/).first().waitFor()
  const tx = btcTx.Transaction.fromRaw(Buffer.from(sentHex, 'hex'))
  assert.equal(btcTx.p2wpkh(tx.getInput(0).finalScriptWitness![1]!).address, btcAddress)
  await shot(page, '4-sent')
  step('with it, the backup alone sends from the same Bitcoin address')
} catch (e) {
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(SHOTS, 'failed.png'), fullPage: true }).catch(() => {})
  throw e
} finally {
  await browser.close()
}
