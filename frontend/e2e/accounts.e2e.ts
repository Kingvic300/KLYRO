/**
 * Browser end-to-end test of M-4: the accounts list on /app/networks. The real frontend (Vite) and
 * backend, Postgres and Redis, against Stellar testnet (the account is created by Klyro's testnet
 * factory) and Sui testnet (address only), driven by Playwright Chromium with Chrome's virtual WebAuthn
 * authenticator (browser automation, not a physical authenticator).
 *
 * Checks: one identity shows an account per chain with its lifecycle; each says what protects it, worded
 * by where the rule holds; a chain paused by staff shows as paused and its send form disappears.
 *
 *   Needs Postgres (PGHOST/PGPORT/PGUSER) and redis on 6391. Funds a fresh testnet paymaster by friendbot.
 *   npx tsx e2e/accounts.e2e.ts
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, type Page } from 'playwright-core'
import { Keypair } from '@stellar/stellar-sdk'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'

const ROOT = join(import.meta.dirname, '../..')
const BACKEND = join(ROOT, 'backend')
const API_PORT = 8798
const WEB_PORT = 5191
const ORIGIN = `http://localhost:${WEB_PORT}`
const DB = 'klyro_accounts_e2e'
const FACTORY = process.env.STELLAR_FACTORY_ID ?? 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const PG_URL = `postgres://${process.env.PGUSER ? `${process.env.PGUSER}@` : ''}${process.env.PGHOST ?? 'localhost'}${process.env.PGPORT ? `:${process.env.PGPORT}` : ''}`
const SHOTS = process.env.SHOTS ?? join(ROOT, 'docs/evidence/accounts-ui')
const STAFF = 'staff-e2e-' + 'x'.repeat(32)
const procs: ChildProcess[] = []
const evidence: Record<string, unknown> = {
  environment: {
    browser: 'Playwright Chromium, headless',
    authenticator: 'CDP virtual WebAuthn authenticator (ctap2, internal, resident keys, UV) — not physical hardware',
    stellar: 'testnet',
    sui: 'testnet (address only)',
  },
}
const step = (name: string, data: Record<string, unknown> = {}) => {
  evidence[name] = data
  console.log(`✔ ${name}`, JSON.stringify(data))
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
mkdirSync(SHOTS, { recursive: true })
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })

function stopAll() {
  for (const p of procs) {
    try {
      process.kill(-p.pid!, 'SIGTERM')
    } catch {
      /* already gone */
    }
  }
}
async function waitHttp(url: string, ms = 90_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).status < 500) return
    } catch {
      /* not up yet */
    }
    await sleep(500)
  }
  throw new Error(`${url} did not come up`)
}

async function start() {
  const paymaster = Keypair.random()
  const fb = await fetch(`https://friendbot.stellar.org?addr=${paymaster.publicKey()}`)
  assert.ok(fb.ok, `friendbot answered ${fb.status}`)
  try {
    execFileSync('dropdb', ['--if-exists', DB], { stdio: 'ignore' })
  } catch {
    /* first run */
  }
  execFileSync('createdb', [DB], { stdio: 'ignore' })
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(API_PORT),
    DATABASE_URL: `${PG_URL}/${DB}`,
    REDIS_URL: 'redis://127.0.0.1:6391/4',
    CORS_ALLOWED_ORIGINS: ORIGIN,
    WEBAUTHN_RP_ID: 'localhost',
    APP_URL: ORIGIN,
    LOG_LEVEL: 'warn',
    WORKERS: '0',
    PAYMASTER_SIGNER: 'none',
    GUARDIAN_SIGNER: 'none',
    STELLAR_NETWORK: 'testnet',
    STELLAR_FACTORY_ID: FACTORY,
    STELLAR_PAYMASTER_SECRET: paymaster.secret(),
    SUI_NETWORK: 'testnet',
    SUI_SPONSOR_SECRET: Ed25519Keypair.generate().getSecretKey(),
    STAFF_EMAILS: 'ops@example.com',
  }
  execFileSync('npx', ['tsx', 'scripts/migrate.ts'], {
    cwd: BACKEND,
    env,
    stdio: 'ignore',
  })
  execFileSync('redis-cli', ['-p', '6391', '-n', '4', 'flushdb'], {
    stdio: 'ignore',
  })
  execFileSync('redis-cli', ['-p', '6391', '-n', '4', 'set', `adm:sess:${createHash('sha256').update(STAFF).digest('hex')}`, 'ops@example.com', 'EX', '3600'], { stdio: 'ignore' })
  procs.push(
    spawn('npx', ['tsx', 'index.ts'], {
      cwd: BACKEND,
      env,
      stdio: process.env.DEBUG_E2E ? 'inherit' : 'ignore',
      detached: true,
    }),
  )
  procs.push(
    spawn('npx', ['vite', '--port', String(WEB_PORT), '--strictPort'], {
      cwd: join(ROOT, 'frontend'),
      env: {
        ...process.env,
        KLYRO_WEB_PORT: String(WEB_PORT),
        KLYRO_API_TARGET: `http://127.0.0.1:${API_PORT}`,
        VITE_KLYRO_API: '/api',
      },
      stdio: 'ignore',
      detached: true,
    }),
  )
  await waitHttp(`http://127.0.0.1:${API_PORT}/health`)
  await waitHttp(`${ORIGIN}/`)
}

const staff = (chain: string, network: string, enabled: boolean, reason?: string) =>
  fetch(`http://127.0.0.1:${API_PORT}/v1/admin/chains/${chain}/${network}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${STAFF}`,
    },
    body: JSON.stringify({ enabled, reason }),
  }).then((r) => {
    assert.equal(r.status, 200, `staff switch answered ${r.status}`)
  })

/** The row of one chain account in the list. */
const row = (page: Page, chain: string, network?: string) => page.locator(`li[data-chain="${chain}"]${network ? `[data-network="${network}"]` : ''}`)

async function main() {
  await start()
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
  })
  // A phone: on a computer Klyro asks for a phone passkey over hybrid transport, which a virtual
  // authenticator cannot provide. On a phone it uses the built-in one.
  const ctx = await browser.newContext({
    baseURL: ORIGIN,
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  try {
    await page.goto('/app')
    await page.getByPlaceholder('Ada’s wallet').fill('Accounts E2E')
    await page.getByRole('button', { name: 'Create with passkey' }).click()
    await page.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}').account?.passkey, null, { timeout: 60_000 })
    await page.goto('/app/security')
    await page.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}').stellar?.address, null, { timeout: 120_000 })
    const address = await page.evaluate(() => JSON.parse(localStorage.getItem('klyro.v1')!).stellar.address as string)
    step('wallet created with a passkey on Stellar testnet', { address })

    /* Every account of the identity, with its lifecycle. */
    await page.goto('/app/networks')
    const show = page.getByRole('button', { name: 'Show my accounts' })
    if (await show.isVisible({ timeout: 5000 }).catch(() => false)) await show.click()
    await page.getByRole('list', { name: 'Chain accounts' }).waitFor({ timeout: 60_000 })
    const stellarRow = row(page, 'stellar', 'testnet')
    await stellarRow.waitFor()
    assert.ok((await stellarRow.innerText()).includes(address.slice(0, 4)), 'the Stellar row shows the wallet address')
    const sui = row(page, 'sui', 'testnet')
    assert.match(await sui.innerText(), /Active/)
    assert.match(await sui.innerText(), /one per address/)
    for (const n of ['base', 'base-sepolia']) {
      const t = await row(page, 'evm', n).innerText()
      assert.match(t, /Receive only/, `${n} says receive only`)
      assert.match(t, /Address ready/, `${n} is derived, not deployed`)
      assert.doesNotMatch(t, /one per address/, `${n} does not claim one key per address`)
    }
    step('accounts listed with their lifecycle', {
      stellar: /Ready to receive|Active/.exec(await stellarRow.innerText())?.[0],
      sui: 'Active',
      evm: 'Address ready · Receive only',
    })

    /* Protections, worded by where they hold. */
    await sui.getByText('What protects this account').click()
    const suiOpen = await sui.innerText()
    assert.match(suiOpen, /Not available on this network\s+Spending limits, Emergency lock, Approved recipients, Guardian recovery/)
    assert.doesNotMatch(suiOpen, /Enforced by the account itself/)
    await stellarRow.getByText('What protects this account').click()
    assert.match(await stellarRow.innerText(), /Enforced by the account itself, wherever you sign\s+Spending limits, Emergency lock, Approved recipients, Guardian recovery/)
    // The Sui panel no longer claims limits it does not enforce.
    assert.equal(await page.getByText('Limits, lock and allowlist apply on Sui').count(), 0)
    assert.equal(await page.getByLabel('Send SUI to').count(), 1)
    await shot(page, '1-accounts')
    step('protections worded by where they hold; Sui claims none it lacks')

    /* Staff pause Sui: the row says so and the send form is gone. */
    await staff('sui', 'testnet', false, 'RPC incident')
    await sleep(11_000) // switches are cached for 10 s per server
    await page.reload()
    await page.getByRole('list', { name: 'Chain accounts' }).waitFor({ timeout: 60_000 })
    assert.match(await row(page, 'sui', 'testnet').innerText(), /Paused by Klyro/)
    await page.getByText('Sending on Sui is paused by Klyro: RPC incident').waitFor()
    assert.equal(await page.getByLabel('Send SUI to').count(), 0)
    await shot(page, '2-sui-paused')
    step('a paused chain shows as paused and hides its send form')

    await staff('sui', 'testnet', true)
    await sleep(11_000)
    await page.reload()
    await page.getByLabel('Send SUI to').waitFor({ timeout: 60_000 })
    step('resumed: the send form is back')
  } catch (e) {
    await shot(page, 'failure').catch(() => {})
    console.log(
      '[page text]',
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 2500),
    )
    throw e
  } finally {
    await browser.close()
    stopAll()
    writeFileSync(join(SHOTS, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n')
  }
}

main().then(
  () => {
    console.log('\nAccounts browser e2e passed')
    process.exit(0)
  },
  (e) => {
    console.error(e)
    stopAll()
    process.exit(1)
  },
)
