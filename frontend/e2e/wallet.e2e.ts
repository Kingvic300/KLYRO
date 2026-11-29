/**
 * Browser end-to-end test: the real frontend (Vite), the real backend, Postgres, Redis and the
 * Klyro program on a local validator, driven by Playwright Chromium.
 *
 * Passkeys come from Chrome's DevTools-protocol VIRTUAL WebAuthn authenticator (CTAP2, resident
 * keys, user verification). That is browser automation, NOT a physical authenticator. The
 * "second device" gets a copy of the first authenticator's credential, which simulates a synced
 * passkey; real cross-device passkey sync was not tested.
 *
 *   npm run e2e -w frontend      (needs the local stack: npm run localnet -w backend)
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js'
import { base58 } from '@scure/base'
import { decodeSession, decodeSmartAccount, deriveSession, sessionTransferIx } from '@klyro/sdk/protocol'
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token'

const ROOT = join(import.meta.dirname, '../..')
const BACKEND = join(ROOT, 'backend')
const RPC = 'http://127.0.0.1:8929'
const API_PORT = 8797
const WEB_PORT = 5190
const ORIGIN = `http://localhost:${WEB_PORT}`
const DB = 'klyro_e2e'
const PROGRAM_ID = 'FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b'
const CHROME =
  process.env.CHROME_PATH ??
  [`${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ??
  'chromium'
// dropdb/createdb read PGHOST, PGPORT and PGUSER; the backend gets the same server.
const PG_URL = `postgres://${process.env.PGUSER ? `${process.env.PGUSER}@` : ''}${process.env.PGHOST ?? 'localhost'}${process.env.PGPORT ? `:${process.env.PGPORT}` : ''}`
const conn = new Connection(RPC, 'confirmed')
const procs: ChildProcess[] = []
let current: Page | null = null
const evidence: Record<string, unknown> = { environment: { browser: 'Playwright Chromium (Chrome for Testing 1248), headless', authenticator: 'CDP virtual WebAuthn authenticator (ctap2, internal, resident keys, UV) — not physical hardware', chain: 'local solana-test-validator', rpc: RPC } }
const step = (name: string, data: Record<string, unknown>) => {
  evidence[name] = data
  console.log(`✔ ${name}`, JSON.stringify(data))
}
/** Each server runs in its own process group, so npx's child (the real server) dies with it. */
function stopAll() {
  for (const p of procs) {
    try {
      process.kill(-p.pid!, 'SIGTERM')
    } catch {
      /* already gone */
    }
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitHttp(url: string, ms = 60_000) {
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

function keypair(path: string) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8'))))
}

async function setup() {
  const auth = keypair(join(BACKEND, '.keys/test-mint-authority.json'))
  if ((await conn.getBalance(auth.publicKey)) < 1e9) await conn.confirmTransaction(await conn.requestAirdrop(auth.publicKey, 2e9), 'confirmed')
  const mintFile = join(BACKEND, '.keys/test-mint.json')
  let mint = existsSync(mintFile) ? JSON.parse(readFileSync(mintFile, 'utf8')).mint : null
  if (!mint || !(await conn.getAccountInfo(new PublicKey(mint)))) {
    mint = (await createMint(conn, auth, auth.publicKey, null, 6)).toBase58()
    writeFileSync(mintFile, JSON.stringify({ mint }))
  }
  execFileSync('bash', ['-c', `dropdb --if-exists ${DB} && createdb ${DB}`])
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(API_PORT),
    DATABASE_URL: `${PG_URL}/${DB}`,
    REDIS_URL: 'redis://127.0.0.1:6391/3',
    CORS_ALLOWED_ORIGINS: ORIGIN,
    WEBAUTHN_RP_ID: 'localhost',
    DEVNET_RPC_URL: RPC,
    DEVNET_PROGRAM_ID: PROGRAM_ID,
    DEVNET_CHAIN: 'localnet',
    DEVNET_PAYMASTER_KEYPAIR: '.keys/paymaster-devnet.json',
    DEVNET_USDC_MINT: mint,
    GUARDIAN_KEY_DIR: '.keys/e2e-guardians',
    APP_URL: ORIGIN,
    LOG_LEVEL: 'warn',
  }
  execFileSync('npx', ['tsx', 'scripts/migrate.ts'], { cwd: BACKEND, env, stdio: 'ignore' })
  execFileSync('redis-cli', ['-p', '6391', '-n', '3', 'flushdb'], { stdio: 'ignore' })
  procs.push(spawn('npx', ['tsx', 'index.ts'], { cwd: BACKEND, env, stdio: process.env.DEBUG_E2E ? 'inherit' : 'ignore', detached: true }))
  procs.push(spawn('npx', ['vite', '--port', String(WEB_PORT), '--strictPort'], { cwd: join(ROOT, 'frontend'), env: { ...process.env, KLYRO_WEB_PORT: String(WEB_PORT), KLYRO_API_TARGET: `http://127.0.0.1:${API_PORT}`, VITE_KLYRO_API: '/api', VITE_SOLANA_RPC: RPC }, stdio: 'ignore', detached: true }))
  await waitHttp(`http://127.0.0.1:${API_PORT}/health`)
  await waitHttp(`${ORIGIN}/`)
  return { mint, auth }
}

async function withAuthenticator(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  return { cdp, authenticatorId }
}

const state = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('klyro.v1') ?? '{}'))

async function main() {
  const { mint, auth } = await setup()
  const browser = await chromium.launch({ executablePath: CHROME, headless: true })
  try {
    /* A. Seedless onboarding with a browser passkey: the account is created on-chain. */
    const ctx1 = await browser.newContext({ baseURL: ORIGIN })
    const page = await ctx1.newPage()
    current = page
    const a1 = await withAuthenticator(ctx1, page)
    if (process.env.DEBUG_E2E) {
      page.on('console', (m) => console.log('[page]', m.type(), m.text()))
      page.on('pageerror', (e) => console.log('[pageerror]', e.message))
      page.on('response', (r) => r.url().includes('/api/') && console.log('[api]', r.status(), r.url()))
    }
    await page.goto('/app')
    await page.getByPlaceholder('Ada’s wallet').fill('E2E wallet')
    await page.getByRole('button', { name: 'Create with passkey' }).click()
    if (process.env.DEBUG_E2E) {
      await sleep(6000)
      console.log('[after click]', (await page.locator('body').innerText()).replace(/\n+/g, ' | '))
    }
    await page.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}').account?.address, null, { timeout: 60_000 }).catch(async (e) => {
      console.log('[page text]', (await page.locator('body').innerText()).slice(0, 1500))
      throw e
    })
    const s1 = await state(page)
    const account = s1.account.address as string
    const vault = s1.account.vault as string
    const onchain = await conn.getAccountInfo(new PublicKey(account), 'confirmed')
    assert.ok(onchain, 'smart account exists on-chain')
    assert.equal(onchain!.owner.toBase58(), PROGRAM_ID)
    const creds = (await a1.cdp.send('WebAuthn.getCredentials', { authenticatorId: a1.authenticatorId })).credentials
    assert.equal(creds.length, 1)
    step('A onboarding', { account, vault, owner: onchain!.owner.toBase58(), activity: s1.activity?.[0]?.title, createTx: s1.activity?.[0]?.signature, residentCredential: creds[0].isResidentCredential })

    /* B/C. Fund the vault with dev USDC (user holds 0 SOL); send 5 USDC through the approval sheet. */
    const vaultAta = await getOrCreateAssociatedTokenAccount(conn, auth, new PublicKey(mint), new PublicKey(vault), true, 'confirmed')
    await mintTo(conn, auth, new PublicKey(mint), vaultAta.address, auth, 20_000_000n, [], { commitment: 'confirmed' })
    const recipient = Keypair.generate().publicKey.toBase58()
    const recAta = await getOrCreateAssociatedTokenAccount(conn, auth, new PublicKey(mint), new PublicKey(recipient), false, 'confirmed')
    assert.equal(await conn.getBalance(new PublicKey(vault)), 0)
    await page.goto('/app/send')
    await page.getByText(/Available 20(\.00)? USDC/).waitFor({ timeout: 30_000 }).catch(async (e) => {
      if (process.env.DEBUG_E2E)
        console.log('[rpc from page]', await page.evaluate(async (v) => {
          const r = await fetch('http://127.0.0.1:8929', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [v, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'jsonParsed' }] }) }).then((x) => x.text()).catch((err) => String(err))
          return { r: r.slice(0, 400), env: (window as any).__rpc }
        }, vault))
      throw e
    })
    await page.getByPlaceholder('Solana address').fill(recipient)
    await page.getByLabel('Amount in USDC').fill('5')
    await page.getByRole('button', { name: /Review/ }).click()
    await page.getByRole('button', { name: /Approve with passkey/ }).click({ timeout: 30_000 })
    await page.getByText(/confirmed on-chain/).waitFor({ timeout: 90_000 })
    assert.equal(await page.getByText('Verification failed').count(), 0, 'no false verification-failure toast')
    const after = await conn.getTokenAccountBalance(recAta.address, 'confirmed')
    assert.equal(after.value.amount, '5000000')
    const s2 = await state(page)
    const sent = s2.activity.find((x: { title: string }) => x.title.startsWith('Sent'))
    step('C sponsored transfer from the browser', { recipientUsdcBaseUnits: after.value.amount, vaultLamports: await conn.getBalance(new PublicKey(vault)), tx: sent?.signature, status: sent?.status })

    /* Contacts sync to the server. */
    await page.getByRole('button', { name: 'Done' }).click()
    await page.goto('/app/contacts')
    const contactAddr = Keypair.generate().publicKey.toBase58()
    await page.getByPlaceholder('Tola').fill('E2E Contact')
    await page.getByPlaceholder('Base58 address').fill(contactAddr)
    await page.locator('form').filter({ has: page.getByPlaceholder('Tola') }).getByRole('button').click()
    await page.getByText('Synced to your other devices').waitFor({ timeout: 15_000 })

    /* Activity page shows the indexer/relayer feed. */
    await page.goto('/app/activity')
    await page.getByText('Sent tokens').first().waitFor({ timeout: 20_000 })
    step('contacts and activity', { contact: contactAddr, activityShows: 'Sent tokens' })

    /* I. Session key: authorize in the UI, the app pays with only that key, then revoke in the UI. */
    await page.goto('/app/sessions')
    await page.getByPlaceholder('Tensor, a game…').fill('E2E App')
    await page.getByLabel('Spend limit').fill('3')
    await page.getByRole('button', { name: /Authorize session/ }).click()
    await page.getByRole('button', { name: /Approve with passkey/ }).click({ timeout: 30_000 })
    await page.getByText(/confirmed on-chain/).waitFor({ timeout: 90_000 })
    await page.getByRole('button', { name: 'Done' }).click()
    const appKey = (await state(page)).sessions[0] as { publicKey: string; secretKey: string }
    const sessionPda = new PublicKey(deriveSession(account, appKey.publicKey, PROGRAM_ID))
    const onchainSession = decodeSession(new Uint8Array((await conn.getAccountInfo(sessionPda, 'confirmed'))!.data))
    assert.equal(onchainSession.tokenLimit, 3_000_000n)
    const sessionKp = Keypair.fromSecretKey(base58.decode(appKey.secretKey))
    const pay = (amount: bigint) => {
      const ix = sessionTransferIx({ programId: PROGRAM_ID, smartAccount: account, sessionKey: appKey.publicKey, payer: auth.publicKey.toBase58(), recipient, asset: 'token', tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', mint, amount })
      const tix = new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(ix.data) })
      return sendAndConfirmTransaction(conn, new Transaction().add(tix), [auth, sessionKp], { commitment: 'confirmed' })
    }
    await pay(1_000_000n)
    assert.equal((await conn.getTokenAccountBalance(recAta.address, 'confirmed')).value.amount, '6000000')
    await assert.rejects(pay(2_500_000n), 'over the 3 USDC session limit')
    await page.getByRole('button', { name: 'Revoke' }).first().click()
    await page.getByRole('button', { name: /Approve with passkey/ }).click({ timeout: 30_000 })
    await page.getByText(/confirmed on-chain/).waitFor({ timeout: 90_000 })
    await page.getByRole('button', { name: 'Done' }).click()
    assert.equal(await conn.getAccountInfo(sessionPda, 'confirmed'), null)
    await assert.rejects(pay(1n), 'revoked key no longer works')
    step('I session key', { sessionKey: appKey.publicKey, limitBaseUnits: onchainSession.tokenLimit.toString(), paidWithoutPasskey: '1000000', overLimitRejected: true, revokedOnchain: true })

    /* J. Fee mode toggle: sponsorship off writes FEE_VAULT on-chain, on writes FEE_AUTO. */
    const feeMode = async () => decodeSmartAccount(new Uint8Array((await conn.getAccountInfo(new PublicKey(account), 'confirmed'))!.data)).feeMode
    for (const want of ['vault', 'auto'] as const) {
      await page.goto('/app/controls')
      await page.getByRole('switch', { name: 'Gas sponsorship' }).click()
      await page.getByRole('button', { name: /Approve with passkey/ }).click({ timeout: 30_000 })
      await page.getByText(/confirmed on-chain/).waitFor({ timeout: 90_000 })
      await page.getByRole('button', { name: 'Done' }).click()
      assert.equal(await feeMode(), want)
    }
    step('J fee mode toggle', { off: 'vault', on: 'auto', vaultLamports: await conn.getBalance(new PublicKey(vault)) })

    /* H. Another client with the same (synced) credential finds the account and contacts. */
    const ctx2 = await browser.newContext({ baseURL: ORIGIN })
    const page2 = await ctx2.newPage()
    current = page2
    const a2 = await withAuthenticator(ctx2, page2)
    await a2.cdp.send('WebAuthn.addCredential', { authenticatorId: a2.authenticatorId, credential: creds[0] })
    if (process.env.DEBUG_E2E) {
      page2.on('console', (m) => console.log('[page2]', m.type(), m.text()))
      page2.on('response', (r) => r.url().includes('/api/') && console.log('[api2]', r.status(), r.url()))
    }
    await page2.goto('/app')
    // A stale copy (older signature counter than the server has seen) is treated as a possible clone.
    const stale = page2.waitForResponse((r) => r.url().includes('/v1/accounts/lookup'))
    await page2.getByRole('button', { name: /I already have a Klyro passkey/ }).click()
    const staleStatus = (await stale).status()
    assert.equal(staleStatus, 401)
    // A current copy (as a sync service would deliver) signs in.
    await a2.cdp.send('WebAuthn.removeCredential', { authenticatorId: a2.authenticatorId, credentialId: creds[0].credentialId })
    const fresh = (await a1.cdp.send('WebAuthn.getCredentials', { authenticatorId: a1.authenticatorId })).credentials[0]
    await a2.cdp.send('WebAuthn.addCredential', { authenticatorId: a2.authenticatorId, credential: fresh })
    await page2.getByRole('button', { name: /I already have a Klyro passkey/ }).click()
    await page2.waitForFunction(() => !!JSON.parse(localStorage.getItem('klyro.v1') ?? '{}').account?.address, null, { timeout: 30_000 })
    const s3 = await state(page2)
    assert.equal(s3.account.address, account)
    await page2.goto('/app/contacts')
    await page2.getByText('E2E Contact').waitFor({ timeout: 15_000 })
    step('H second client (simulated synced passkey)', { staleCounterCopyRejected: staleStatus, sameAccount: s3.account.address === account, contactVisible: true, note: 'credential copied between two virtual authenticators; not a real cross-device sync' })

    /* A forged-assertion attempt from the browser context is refused by the server. */
    const forged = await page2.evaluate(async () => {
      const s = JSON.parse(sessionStorage.getItem('klyro.apiSession') ?? '{}')
      const r = await fetch('/api/v1/relay', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${s.accessToken}`, 'x-network': 'devnet' },
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), nonce: '1', expiresAt: Math.floor(Date.now() / 1000) + 300, vaultFee: '0', action: { type: 'transfer_sol', recipient: '11111111111111111111111111111112', lamports: '1' }, assertion: { credentialId: 'AAAA', authenticatorData: 'AAAA', clientDataJSON: 'AAAA', signature: 'AAAA' } }),
      })
      return { status: r.status, body: await r.json() }
    })
    assert.equal(forged.status, 400)
    step('forged relay from the browser', { status: forged.status, code: forged.body.code })
    await ctx1.close()
    await ctx2.close()
  } catch (e) {
    if (current) console.error('[page at failure]', (await current.locator('body').innerText().catch(() => '')).replace(/\n+/g, ' | ').slice(-1500))
    throw e
  } finally {
    await browser.close()
    stopAll()
  }
  mkdirSync(join(ROOT, 'docs/evidence'), { recursive: true })
  writeFileSync(join(ROOT, 'docs/evidence/browser-e2e.json'), JSON.stringify(evidence, null, 2))
  console.log('\nBrowser E2E passed. Evidence: docs/evidence/browser-e2e.json')
}

main().catch(async (e) => {
  if (current) console.error('[page at failure]', (await current.locator('body').innerText().catch(() => '')).replace(/\n+/g, ' | ').slice(-1500))
  stopAll()
  console.error(e)
  process.exit(1)
})
