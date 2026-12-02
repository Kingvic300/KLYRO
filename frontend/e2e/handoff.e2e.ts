/**
 * Two-device browser test: a computer with no built-in passkey (Firefox on Linux) is signed in by a
 * phone. Two separate Chromium contexts: the "computer" has no authenticator at all; the "phone"
 * has Chrome's virtual WebAuthn authenticator (browser automation, not a physical device).
 *
 * Needs the app running against Stellar testnet (backend with STELLAR_* set, frontend dev server):
 *   KLYRO_WEB=http://localhost:5180 npx tsx e2e/handoff.e2e.ts
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chromium, type Page } from 'playwright-core'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { nativeSac, paymasterTransfer, type StellarNet } from '../../backend/src/stellar/core'

const WEB = process.env.KLYRO_WEB ?? 'http://localhost:5180'
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, '../../docs/evidence/handoff')
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
mkdirSync(SHOTS, { recursive: true })
const net: StellarNet = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
  factoryId: process.env.STELLAR_FACTORY_ID ?? 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ',
  paymaster: Keypair.fromSecret(process.env.STELLAR_PAYMASTER_SECRET ?? execFileSync('stellar', ['keys', 'show', 'klyro-testnet'], { encoding: 'utf8' }).trim()),
}

/** Pay from the computer: paste, amount, review. Leaves the review sheet open. */
async function startPayment(page: Page, to: string, amount: string) {
  await page.goto('/app/pay')
  await page.getByLabel(/Or paste an address/).fill(to)
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByText(/Balance \d/).waitFor({ timeout: 30_000 })
  if (!(await page.getByRole('button', { name: 'XLM', exact: true }).count())) await page.getByRole('button', { name: 'USDC', exact: true }).click()
  await page.getByRole('button', { name: 'XLM', exact: true }).waitFor()
  await page.getByPlaceholder('0.00').fill(amount)
  await page.getByRole('button', { name: 'Review payment' }).click()
  const sheet = page.getByRole('dialog', { name: 'Review' })
  await sheet.getByText(new RegExp(`sending ${amount} XLM`)).waitFor({ timeout: 60_000 }).catch(async (e) => {
    await page.screenshot({ path: join(SHOTS, 'fail-review.png'), fullPage: true })
    throw e
  })
  if (await sheet.getByText('I have read the warnings').count()) await sheet.getByText('I have read the warnings').click()
  return sheet
}
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
const step = (name: string, data: Record<string, unknown> = {}) => console.log(`✔ ${name}`, JSON.stringify(data))

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true })
  // The computer: Firefox on Linux, no Face ID / fingerprint / Windows Hello, no authenticator.
  const pc = await browser.newContext({ baseURL: WEB, viewport: { width: 1280, height: 900 }, userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0' })
  await pc.addInitScript(() => {
    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => false
    if ('getClientCapabilities' in PublicKeyCredential) (PublicKeyCredential as unknown as { getClientCapabilities: () => Promise<object> }).getClientCapabilities = async () => ({ userVerifyingPlatformAuthenticator: false, passkeyPlatformAuthenticator: false })
  })
  const computer = await pc.newPage()
  // The phone: its own browser, with a passkey authenticator.
  const ph = await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' })
  const phone = await ph.newPage()
  const cdp = await ph.newCDPSession(phone)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  for (const [who, p] of [['computer', computer], ['phone', phone]] as const) p.on('pageerror', (e) => console.log(`[${who} pageerror]`, e.message))

  try {
    // 1. The computer offers the phone, and opens a sign-in request.
    await computer.goto('/app')
    // Read the link the QR code shows, as a phone camera would.
    const qrUrl = await computer.locator('[data-qr-url]').getAttribute('data-qr-url', { timeout: 30_000 })
    const id = new URL(qrUrl!).searchParams.get('handoff')!
    // Only the phone is offered: no PIN key, no security key.
    assert.equal(await computer.getByRole('button', { name: /Create with/ }).count(), 0)
    await computer.getByText('Waiting for your phone…').waitFor()
    await shot(computer, '1-computer-qr')
    step('computer shows the QR sign-in request', { id: id.slice(0, 6) })

    // 2. The phone opens the QR link and creates its wallet with a passkey.
    await phone.goto(qrUrl!)
    await phone.getByPlaceholder('Ada’s wallet').fill('Ada phone')
    await phone.getByRole('button', { name: 'Create with passkey' }).click()

    // 3. Signed in, the phone asks to sign the computer in, and approves with the passkey.
    const sheet = phone.getByRole('dialog', { name: 'Sign in on your computer' })
    await sheet.getByText('Sign in on Firefox on Linux?').waitFor({ timeout: 60_000 })
    await shot(phone, '2-phone-approve')
    step('phone asks: Sign in on Firefox on Linux?')
    await sheet.getByRole('button', { name: 'Approve with passkey' }).click()
    await phone.getByText('Computer signed in').waitFor({ timeout: 120_000 })
    assert.equal(new URL(phone.url()).searchParams.get('handoff'), null) // the code is dropped from the URL
    const phoneWallet = await phone.evaluate(() => JSON.parse(localStorage.getItem('klyro.v1') ?? '{}')?.stellar?.address ?? null)
    step('phone approved', { wallet: phoneWallet })

    // 4. The computer signs in by itself, to the same wallet.
    await computer.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}')?.stellar?.address, null, { timeout: 30_000 })
    await computer.getByText('Waiting for your phone…').waitFor({ state: 'detached', timeout: 10_000 })
    const pcWallet = await computer.evaluate(() => JSON.parse(localStorage.getItem('klyro.v1') ?? '{}')?.stellar?.address ?? null)
    await computer.waitForTimeout(1500)
    await shot(computer, '3-computer-signed-in')
    step('computer signed in by itself', { wallet: pcWallet })
    if (phoneWallet && pcWallet) assert.equal(pcWallet, phoneWallet)

    // 5. Locked, the computer can't use a passkey: it unlocks when the phone approves again.
    await computer.getByRole('button', { name: 'Lock wallet' }).first().click()
    await computer.getByText('Unlock from your phone').waitFor({ timeout: 10_000 })
    await computer.getByText('Set a screen lock on your phone first.').waitFor()
    assert.equal(await computer.getByRole('button', { name: 'Unlock with passkey' }).count(), 0)
    await computer.locator('[data-qr-url]').getAttribute('data-qr-url', { timeout: 30_000 })
    await computer.waitForTimeout(500)
    await shot(computer, '4-computer-locked')
    // The phone uses Klyro's own Scan (a photo of the code: headless browsers have no camera).
    const qrPng = await computer.locator('[data-qr-url]').screenshot()
    await phone.getByRole('button', { name: 'Scan a QR code' }).click()
    const scan = phone.getByRole('dialog', { name: 'Scan' })
    await scan.locator('input[type=file]').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer: qrPng })
    step('phone scanned the computer QR with Klyro Scan')
    const sheet2 = phone.getByRole('dialog', { name: 'Sign in on your computer' })
    await sheet2.getByRole('button', { name: 'Approve with passkey' }).click()
    await phone.getByText('Computer signed in').waitFor({ timeout: 60_000 })
    await computer.getByText('Unlock from your phone').waitFor({ state: 'detached', timeout: 30_000 })
    await shot(computer, '5-computer-unlocked')
    step('computer unlocked from the phone')

    // 6. A payment from the computer is approved on the phone.
    await paymasterTransfer(net, nativeSac(net.passphrase), pcWallet!, 100_000_000n) // 10 XLM to spend
    // Tier 1 (NIN) to send; the test server checks NINs with a mock. The computer is already signed in.
    await computer.goto('/app/verify')
    await computer.getByLabel('NIN').fill(`2${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}8902`)
    await computer.getByLabel('First name').first().fill('Ada')
    await computer.getByLabel('Last name').first().fill('Obi')
    await computer.getByLabel('Date of birth').first().fill('1990-01-01')
    await computer.getByRole('button', { name: 'Verify NIN' }).click()
    await computer.getByText(/Verified \(NIN ending 8902\)/).waitFor({ timeout: 30_000 })
    const payee = net.paymaster.publicKey()
    let sheetPc = await startPayment(computer, payee, '0.5')
    await sheetPc.getByText('Set a wallet PIN').waitFor() // no PIN yet: offered next to the phone
    await sheetPc.getByRole('button', { name: 'Approve on your phone' }).click()
    await sheetPc.getByText('Waiting for your phone…').waitFor()
    await shot(computer, '6-computer-waiting-for-phone')
    const ask = phone.getByRole('dialog', { name: 'Approve a payment from your computer' })
    await ask.getByText('From Firefox on Linux').waitFor({ timeout: 30_000 }) // found while Klyro is open on the phone
    await shot(phone, '7-phone-approve-payment')
    await ask.getByRole('button', { name: /Approve with Face ID/ }).click()
    await sheetPc.getByText(/Confirmed in ledger/).waitFor({ timeout: 90_000 })
    step('computer payment approved on the phone')
    await sheetPc.getByRole('button', { name: 'Close' }).last().click()

    // 7. Set a wallet PIN on the computer (the phone approves the allowance once).
    await computer.goto('/app/security#wallet-pin')
    const pinPanel = computer.locator('#wallet-pin')
    await pinPanel.getByRole('button', { name: 'XLM', exact: true }).click()
    await pinPanel.getByLabel('Allowance').fill('1')
    await pinPanel.getByLabel(/New PIN/).fill('482916')
    await pinPanel.getByLabel('Confirm PIN').fill('482916')
    await pinPanel.getByRole('button', { name: 'Set wallet PIN' }).click()
    const sessionSheet = computer.getByRole('dialog', { name: 'Review' })
    await sessionSheet.getByRole('status', { name: /Checking the transaction/ }).waitFor({ state: 'detached', timeout: 60_000 })
    await sessionSheet.getByText('The app can pay anyone').waitFor() // the allowance is not fixed to one recipient: said plainly
    await shot(computer, 'session-review')
    await sessionSheet.getByText('I have read the warnings').click()
    await sessionSheet.getByRole('button', { name: 'Approve on your phone' }).click()
    await ask.getByRole('button', { name: /Approve with Face ID/ }).click({ timeout: 30_000 })
    await sessionSheet.getByText(/Confirmed in ledger/).waitFor({ timeout: 90_000 })
    await sessionSheet.getByRole('button', { name: 'Close' }).last().click()
    await pinPanel.getByText(/of 1 XLM left/).waitFor({ timeout: 30_000 })
    await shot(computer, '8-computer-wallet-pin-set')
    step('wallet PIN set, approved on the phone')

    // 8. Pay within the allowance with the PIN alone: no phone.
    sheetPc = await startPayment(computer, payee, '0.2')
    await sheetPc.getByText(/left on this computer's allowance/).waitFor({ timeout: 30_000 }).catch(async (e) => {
      await shot(computer, 'fail-pin')
      console.log('DEBUG', JSON.stringify(await computer.evaluate(async () => {
        const st = JSON.parse(localStorage.getItem('klyro.v1') ?? '{}')
        const k = Object.keys(localStorage).find((x) => x.startsWith('klyro.walletPin.'))
        const w = k ? JSON.parse(localStorage.getItem(k)!) : null
        const s = w ? await fetch(`http://localhost:8788/v1/stellar/accounts/${st.stellar?.address}/sessions/${w.sessionKey}`).then((r) => r.text()) : null
        return { wallet: st.stellar?.address, pinKey: k, w: w && { asset: w.asset, limit: w.limit, exp: w.expiresAt, now: Math.floor(Date.now() / 1000) }, s }
      })))
      throw e
    })
    await sheetPc.getByLabel('Wallet PIN').fill('482916')
    await shot(computer, '9-computer-pay-with-pin')
    await sheetPc.getByRole('button', { name: 'Pay with PIN' }).click()
    await sheetPc.getByText(/Confirmed in ledger/).waitFor({ timeout: 90_000 })
    step('paid 0.2 XLM with the wallet PIN')
    await sheetPc.getByRole('button', { name: 'Close' }).last().click()

    // 9. The same code cannot be used again.
    const again = await phone.request.get(`${process.env.KLYRO_API ?? 'http://localhost:8788'}/v1/stellar/handoff/${id}`)
    assert.deepEqual(await again.json(), { status: 'expired' })
    step('the code is spent')
    console.log('\nTWO-DEVICE HANDOFF PASSED')
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
