/**
 * Browser end-to-end test of the Stellar screens: the real frontend and backend against Stellar
 * testnet, driven by Playwright Chromium with Chrome's virtual WebAuthn authenticator (browser
 * automation, not a physical authenticator).
 *
 * Needs the app running (npm run server with STELLAR_* and KYC_PROVIDER=mock set, and npm run dev):
 *   KLYRO_WEB=http://localhost:5180 STELLAR_PAYMASTER_SECRET=S... npx tsx e2e/stellar.e2e.ts
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, type Page } from 'playwright-core'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import { balance, nativeSac, paymasterTransfer, type StellarNet } from '../../backend/src/stellar/core'

const WEB = process.env.KLYRO_WEB ?? 'http://localhost:5180'
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, '../../docs/evidence/stellar-ui')
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const secret = process.env.STELLAR_PAYMASTER_SECRET ?? execFileSync('stellar', ['keys', 'show', 'klyro-testnet'], { encoding: 'utf8' }).trim()
const net: StellarNet = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
  factoryId: process.env.STELLAR_FACTORY_ID ?? 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ',
  paymaster: Keypair.fromSecret(secret),
}
const XLM = nativeSac(net.passphrase)
// A fresh payee (Klyro never flags its own paymaster as a new recipient).
const payeeKey = Keypair.random()
const payee = payeeKey.publicKey()
mkdirSync(SHOTS, { recursive: true })
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
const step = (name: string, data: Record<string, unknown> = {}) => console.log(`✔ ${name}`, JSON.stringify(data))

/** Opens the review sheet's confirm, waits for the ledger confirmation and closes the sheet. */
async function confirm(page: Page, ack = false) {
  const sheet = page.getByRole('dialog', { name: 'Review' })
  await sheet.getByRole('button', { name: /Confirm with passkey|Blocked/ }).waitFor({ timeout: 60_000 })
  if (ack) await sheet.getByText('I have read the warnings').click()
  await sheet.getByRole('button', { name: 'Confirm with passkey' }).click()
  await sheet.getByText(/Confirmed in ledger/).waitFor({ timeout: 90_000 })
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: 1280, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })

  try {
    await fetch(`https://friendbot.stellar.org?addr=${payee}`)
    await page.goto('/app')
    await page.getByPlaceholder('Ada’s wallet').fill('Stellar E2E')
    await page.getByRole('button', { name: 'Create with passkey' }).click()
    await page.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}').account?.passkey, null, { timeout: 60_000 })
    step('wallet created with a passkey')

    /* Stellar account: one tap, deployed by the factory, paid by Klyro. */
    await page.goto('/app/security')
    await page.getByRole('button', { name: 'Create Stellar account' }).click()
    await page.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}').stellar?.address, null, { timeout: 90_000 })
    const address = await page.evaluate(() => JSON.parse(localStorage.getItem('klyro.v1')!).stellar.address as string)
    assert.match(address, /^C[A-Z2-7]{55}$/)
    await paymasterTransfer(net, XLM, address, 200_000_000n)
    await page.reload()
    await page.getByText('Transfers are on').waitFor({ timeout: 30_000 })
    await shot(page, '1-security')
    step('Stellar account created and funded', { address })

    /* Emergency lock and unlock, each confirmed on-chain. */
    await page.getByRole('button', { name: 'Lock now' }).click()
    await confirm(page)
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
    await page.getByText(/Locked .* by you/).waitFor({ timeout: 30_000 })
    await shot(page, '2-locked')
    await page.getByRole('button', { name: 'Unlock' }).click()
    await page.getByRole('dialog').getByText('Unlock the account').waitFor()
    await confirm(page)
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
    await page.getByText('Transfers are on').waitFor({ timeout: 30_000 })
    step('emergency lock and unlock')

    /* An XLM limit: 5 per transfer, 8 a day. */
    await page.getByRole('button', { name: 'XLM', exact: true }).click()
    await page.getByLabel('Per transfer').fill('5')
    await page.getByLabel('Per day (UTC)').fill('8')
    await page.getByRole('button', { name: 'Set limit' }).click()
    await confirm(page)
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
    await page.getByText(/0 \/ 8 XLM/).waitFor({ timeout: 30_000 })
    step('XLM limit set on-chain')

    /* Tier 1 with a NIN (mock provider). */
    await page.goto('/app/verify')
    await page.getByRole('button', { name: 'Confirm with passkey' }).click()
    // A fresh NIN each run: one identity can verify only one account.
    await page.getByLabel('NIN').fill(`1${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}8901`)
    await page.getByLabel('First name').first().fill('Ada')
    await page.getByLabel('Last name').first().fill('Obi')
    await page.getByLabel('Date of birth').first().fill('1990-01-01')
    await page.getByRole('button', { name: 'Verify NIN' }).click()
    await page.getByText(/Verified \(NIN ending 8901\)/).waitFor({ timeout: 30_000 })
    await shot(page, '3-tiers')
    step('NIN verified, tier 1')

    /* Pay: paste, amount, review (with the risks), passkey, receipt. */
    await page.goto('/app/pay')
    await page.getByLabel(/Or paste an address/).fill(payee)
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByText(/Balance \d/).waitFor({ timeout: 30_000 })
    if (!(await page.getByRole('button', { name: 'XLM', exact: true }).count())) await page.getByRole('button', { name: 'USDC', exact: true }).click()
    await page.getByRole('button', { name: 'XLM', exact: true }).waitFor()
    await page.getByPlaceholder('0.00').fill('1')
    await page.getByRole('button', { name: 'Review payment' }).click()
    const sheet = page.getByRole('dialog', { name: 'Review' })
    await sheet.getByText(/sending 1 XLM/).waitFor({ timeout: 60_000 })
    await sheet.getByText('First payment to this address').waitFor()
    await shot(page, '4-review')
    await confirm(page, true)
    await sheet.getByRole('link', { name: 'Receipt' }).click()
    await page.getByText('Klyro receipt').waitFor()
    await page.getByText(/confirmed ·/).waitFor({ timeout: 30_000 })
    await shot(page, '5-receipt')
    const bal = await balance(net, XLM, address)
    assert.equal(bal, 190_000_000n)
    step('paid 1 XLM by passkey, receipt public', { balance: bal.toString(), receipt: page.url() })

    /* Over the on-chain limit: blocked before signing. */
    await page.goto('/app/pay')
    await page.getByLabel(/Or paste an address/).fill(payee)
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByText(/Balance \d/).waitFor({ timeout: 30_000 })
    if (!(await page.getByRole('button', { name: 'XLM', exact: true }).count())) await page.getByRole('button', { name: 'USDC', exact: true }).click()
    await page.getByRole('button', { name: 'XLM', exact: true }).waitFor()
    await page.getByPlaceholder('0.00').fill('6')
    await page.getByRole('button', { name: 'Review payment' }).click()
    await sheet.getByText('Over your XLM per-transfer limit').waitFor({ timeout: 60_000 })
    assert.ok(await sheet.getByRole('button', { name: 'Blocked' }).isDisabled())
    await shot(page, '6-blocked')
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    step('over-limit payment blocked before signing')

    /* Network mismatch: an Ethereum address is refused with a warning. */
    await page.getByRole('button', { name: 'Back' }).click()
    await page.getByLabel(/Or paste an address/).fill('0x52908400098527886E0F7030069857D2E4169EE7')
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByText(/looks like a Ethereum or Base address/).waitFor()
    step('network mismatch warned')

    /* Payment request link, then the timeline and the portfolio render. */
    await page.goto('/app/requests')
    await page.getByLabel(/Amount/).fill('2')
    await page.getByRole('button', { name: 'Create payment link' }).click()
    await page.getByText(/\/pay\//).first().waitFor({ timeout: 20_000 })
    await shot(page, '7-request')
    await page.goto('/app/security')
    await page.getByText('Security timeline').waitFor()
    await page.getByText('Emergency lock').first().waitFor({ timeout: 30_000 })
    await shot(page, '8-timeline')
    await page.goto('/app/portfolio')
    await page.getByText('Net worth').waitFor()
    await page.waitForTimeout(4000)
    await shot(page, '9-portfolio')
    await page.goto('/app/networks')
    await page.waitForTimeout(4000)
    await shot(page, '10-networks')
    step('requests, timeline, portfolio and networks render', { shots: SHOTS })
  } catch (e) {
    await shot(page, 'failure').catch(() => {})
    console.log('[page text]', (await page.locator('body').innerText().catch(() => '')).slice(0, 2000))
    throw e
  } finally {
    await browser.close()
  }
}

main().then(
  () => console.log('\nStellar browser e2e passed'),
  (e) => {
    console.error(e)
    process.exit(1)
  },
)
