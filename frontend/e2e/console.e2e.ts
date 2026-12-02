/**
 * Developer access in the browser: apply, staff approve on the admin page (the code shows there),
 * sign in to the console with a Klyro wallet, unlock it with the code (a wrong one is refused), create an app.
 *
 *   KLYRO_WEB=http://localhost:5180 ADMIN_TOKEN=... npx tsx e2e/console.e2e.ts
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, type Page } from 'playwright-core'

const WEB = process.env.KLYRO_WEB ?? 'http://localhost:5180'
const ADMIN = process.env.ADMIN_TOKEN ?? ''
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, '../../docs/evidence/console')
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
mkdirSync(SHOTS, { recursive: true })
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
const step = (name: string) => console.log(`✔ ${name}`)

async function main() {
  assert.ok(ADMIN.length >= 24, 'Set ADMIN_TOKEN to the server admin token')
  const browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: 1280, height: 900 } })
  const page = await ctx.newPage()
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  const company = `Acme ${Date.now()}`
  try {
    // 1. Apply.
    await page.goto('/developers/apply')
    await page.getByLabel('Your name').fill('Ada Obi')
    await page.getByLabel('Company or app').fill(company)
    await page.getByLabel('Work email').fill('ada@acme.example')
    await page.getByLabel('What will you build?').fill('Our users buy credits with naira inside our app.')
    await page.getByRole('button', { name: 'Request access' }).click()
    await page.getByText('Request received').waitFor({ timeout: 30_000 })
    await shot(page, '1-applied')
    step('applied')

    // 2. Staff approve; the code shows on the page.
    await page.goto('/admin/developers')
    await page.getByLabel('Admin token').fill(ADMIN)
    await page.getByRole('button', { name: 'Continue' }).click()
    const card = page.locator('section', { hasText: company })
    await card.getByRole('button', { name: 'Approve and email a code' }).click({ timeout: 30_000 })
    const codeEl = page.locator('section', { hasText: 'Codes issued now' }).getByText(/^KLY-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    await codeEl.waitFor({ timeout: 30_000 })
    const code = (await codeEl.textContent())!.trim()
    await shot(page, '2-admin-approved')
    step(`approved, code ${code.slice(0, 4)}…`)

    // 3. The developer makes a Klyro wallet, then opens the console.
    await page.goto('/app')
    await page.getByPlaceholder('Ada’s wallet').fill('Acme dev')
    await page.getByRole('button', { name: 'Create with passkey' }).click()
    await page.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}').stellar?.address, null, { timeout: 90_000 })
    await page.goto('/console')
    // One passkey check per tab before the console reads developer access.
    await page.getByRole('button', { name: 'Confirm with passkey' }).click({ timeout: 30_000 })
    await page.getByLabel('Invite code').fill('KLY-AAAA-BBBB')
    await page.getByRole('button', { name: 'Unlock the console' }).click()
    await page.getByText('Code not accepted').waitFor({ timeout: 20_000 })
    await page.getByLabel('Invite code').fill(code)
    await page.getByRole('button', { name: 'Unlock the console' }).click()
    await page.getByText(`Developer access for ${company}`).waitFor({ timeout: 20_000 })
    await shot(page, '3-console-unlocked')
    step('console unlocked with the code (a wrong one was refused)')

    // 4. Create an app.
    await page.getByLabel(/App name|Name/).first().fill('Acme credits')
    await page.getByRole('button', { name: /Create app/ }).click()
    await page.getByText(/API key/).first().waitFor({ timeout: 20_000 })
    await shot(page, '4-app-created')
    step('app created, key shown once')
    console.log('\nCONSOLE FLOW PASSED')
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
