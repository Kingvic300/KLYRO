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
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.KLYRO_WEB ?? 'http://localhost:5180'
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, '../../docs/evidence/handoff')
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
mkdirSync(SHOTS, { recursive: true })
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
    const unlockUrl = await computer.locator('[data-qr-url]').getAttribute('data-qr-url', { timeout: 30_000 })
    await shot(computer, '4-computer-locked')
    await phone.goto(unlockUrl!)
    const sheet2 = phone.getByRole('dialog', { name: 'Sign in on your computer' })
    await sheet2.getByRole('button', { name: 'Approve with passkey' }).click()
    await phone.getByText('Computer signed in').waitFor({ timeout: 60_000 })
    await computer.getByText('Unlock from your phone').waitFor({ state: 'detached', timeout: 30_000 })
    await shot(computer, '5-computer-unlocked')
    step('computer unlocked from the phone')

    // 6. The same code cannot be used again.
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
