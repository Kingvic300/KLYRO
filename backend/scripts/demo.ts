/**
 * Part 1 demonstration: the real backend (HTTP server + workers) against a local Solana
 * validator running the Klyro program, with Postgres and Redis.
 *
 * Environment, stated plainly: LOCAL VALIDATOR execution (not devnet). The passkey is a
 * VirtualPasskey, a genuine P-256 cryptographic test credential, NOT a browser/hardware
 * authenticator. No external providers are called.
 *
 *   npm run localnet   # once: validator + program + paymaster
 *   npm run migrate
 *   npm run demo       # writes docs/evidence/part1-demo.json
 */
import { serve } from '@hono/node-server'
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js'
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token'
import { challengeFor, encodeActionMessage, encodeCreateMessage, type Action, type Policy } from '@klyro/sdk/protocol'
import { VirtualPasskey, ORIGIN } from '../test/virtual-passkey'
import { b64url, sha256 } from '../src/lib/encoding'
import { ed25519 } from '@noble/curves/ed25519.js'
import { KlyroClient } from '@klyro/sdk'
import { encodeInitRecoveryMessage, executeRecoveryIx } from '@klyro/sdk/protocol'
import { TransactionMessage, VersionedTransaction } from '@solana/web3.js'

const ROOT = join(import.meta.dirname, '..')
const RPC = process.env.DEVNET_RPC_URL ?? 'http://127.0.0.1:8929'
const PROGRAM = process.env.DEVNET_PROGRAM_ID ?? '9cYdxP2Qy7uSAd8cxmf5xKNVaV4yc1SDVLjDrTnndVbG'
const conn = new Connection(RPC, 'confirmed')
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const evidence: Record<string, unknown> = { environment: { execution: 'local solana-test-validator', rpc: RPC, programId: PROGRAM, passkey: 'VirtualPasskey (P-256 cryptographic test credential, not a browser authenticator)', providers: 'none called' } }
const log = (step: string, data: Record<string, unknown>) => {
  evidence[step] = data
  console.log(`\n▶ ${step}\n${JSON.stringify(data, null, 2)}`)
}
const check = (cond: boolean, what: string) => {
  if (!cond) throw new Error(`DEMO CHECK FAILED: ${what}`)
}

// A dev-only "USDC" mint with 6 decimals, owned by a key in .keys/.
const authPath = join(ROOT, '.keys/demo-mint-authority.json')
if (!existsSync(authPath)) writeFileSync(authPath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 })
const auth = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(authPath, 'utf8'))))
if ((await conn.getBalance(auth.publicKey)) < LAMPORTS_PER_SOL) await conn.confirmTransaction(await conn.requestAirdrop(auth.publicKey, 2 * LAMPORTS_PER_SOL), 'confirmed')
const mintFile = join(ROOT, '.keys/demo-mint.json')
let mint: string = existsSync(mintFile) ? JSON.parse(readFileSync(mintFile, 'utf8')).mint : ''
if (!mint || !(await conn.getAccountInfo(new PublicKey(mint)))) {
  mint = (await createMint(conn, auth, auth.publicKey, null, 6)).toBase58()
  writeFileSync(mintFile, JSON.stringify({ mint }))
}
process.env.DEVNET_USDC_MINT = mint
process.env.DEVNET_RPC_URL = RPC
process.env.DEVNET_PROGRAM_ID = PROGRAM
process.env.DEVNET_CHAIN ??= 'localnet'
process.env.DEVNET_PAYMASTER_KEYPAIR ??= join(ROOT, '.keys/paymaster-devnet.json')
process.env.LOG_LEVEL ??= 'warn'
// Assistant: a real Groq call when GROQ_API_KEY is set; otherwise a SIMULATED Groq response (labelled in the evidence).
const groqLive = !!process.env.GROQ_API_KEY
if (!groqLive) process.env.GROQ_API_KEY = 'simulated-groq-no-key'
const demoFetch: typeof fetch = async (input, init) => {
  if (!groqLive && String(input).startsWith('https://api.groq.com/')) {
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Here is the payment for you to review.', tool_calls: [{ type: 'function', function: { name: 'transfer', arguments: JSON.stringify({ to: 'Recipient', amount: 1, asset: 'USDC' }) } }] } }] }), { status: 200 })
  }
  return globalThis.fetch(input, init)
}

// Start the real server with workers.
const { loadConfig } = await import('../src/config')
const { buildCtx } = await import('../src/bootstrap')
const { createApp } = await import('../src/app')
const { startWorkers } = await import('../src/workers')
const cfg = loadConfig()
const ctx = await buildCtx(cfg, { fetch: demoFetch })
const { db, redis, chains } = ctx
const stop = startWorkers(ctx, { relayMs: 500, indexMs: 2_000 })
const server = serve({ fetch: createApp(ctx).fetch, port: 0, hostname: '127.0.0.1' })
await new Promise((r) => server.once('listening', r))
const BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`
const paymaster = chains.devnet!.paymaster!.publicKey.toBase58()

async function call(method: string, path: string, body?: unknown, token?: string, extra: Record<string, string> = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { origin: ORIGIN, 'x-network': 'devnet', ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, body: (await res.json()) as any }
}
const sol = (a: string) => conn.getBalance(new PublicKey(a), 'confirmed')
async function tokens(owner: string) {
  const r = await conn.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) }, 'confirmed')
  return r.value.reduce((n, v) => n + BigInt(v.account.data.parsed.info.tokenAmount.amount), 0n).toString()
}
async function waitJob(id: string, token: string) {
  for (let i = 0; i < 120; i++) {
    const j = await call('GET', `/v1/relay/${id}`, undefined, token)
    if (['confirmed', 'failed'].includes(j.body.status) && j.body.feeFinal) return j.body
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('job did not settle')
}
async function signed(pk: VirtualPasskey, token: string, action: Action, json: Record<string, unknown>, key = randomUUID(), forge = false) {
  const me = (await call('GET', '/v1/accounts/me', undefined, token)).body
  const expiresAt = Math.floor(Date.now() / 1000) + 300
  const msg = encodeActionMessage({ chainId: me.chainId, programId: me.programId, smartAccount: me.address, signer: pk.publicKey, nonce: BigInt(me.nonce), expiresAt: BigInt(expiresAt), vaultFee: 0n, action })
  const assertion = forge ? new VirtualPasskey().assert(Buffer.from(challengeFor(msg), 'base64url')) : pk.assert(Buffer.from(challengeFor(msg), 'base64url'))
  if (forge) assertion.credentialId = pk.credentialId
  return { idempotencyKey: key, nonce: me.nonce, expiresAt, vaultFee: '0', action: json, assertion }
}

try {
  // 1–3: passkey → smart account created on-chain → registry verifies it.
  const pk = new VirtualPasskey()
  const proto = (await call('GET', '/v1/protocol')).body
  const ch = (await call('POST', '/v1/auth/challenge', { purpose: 'register' })).body
  const policy: Policy = { solPerTx: 1_000_000_000n, solDaily: 2_000_000_000n, tokenMint: mint, tokenPerTx: 200_000_000n, tokenDaily: 500_000_000n }
  const expiresAt = Math.floor(Date.now() / 1000) + 300
  const createMsg = encodeCreateMessage({ chainId: proto.chainId, programId: proto.programId, publicKey: pk.publicKey, kind: 'webauthn', serverNonce: Buffer.from(ch.challenge, 'base64url'), expiresAt: BigInt(expiresAt), policy })
  const reg = await call('POST', '/v1/accounts', {
    challengeId: ch.challengeId,
    publicKey: b64url(pk.publicKey),
    kind: 'webauthn',
    policy: { solPerTx: '1000000000', solDaily: '2000000000', tokenMint: mint, tokenPerTx: '200000000', tokenDaily: '500000000' },
    expiresAt,
    assertion: pk.assert(sha256(createMsg)),
  })
  check(reg.status === 201, `registration ${JSON.stringify(reg.body)}`)
  const { address, vault } = reg.body.account
  const row = (await db.query('select a.address, a.vault, a.verified_at, g.kind, g.rp_id from accounts a join signers g on g.account_id = a.id where g.credential_id = $1', [pk.credentialId])).rows[0]
  log('1-3 seedless onboarding', { createAccountTx: reg.body.signature, smartAccount: address, vault, registryRow: row, onchainOwner: (await conn.getAccountInfo(new PublicKey(address)))?.owner.toBase58() })

  // 4: sign in → session.
  const sch = (await call('POST', '/v1/auth/challenge', { purpose: 'session' })).body
  const sess = await call('POST', '/v1/auth/session', { challengeId: sch.challengeId, assertion: pk.assert(Buffer.from(sch.challenge, 'base64url')) })
  check(sess.status === 200, 'sign-in')
  const token = sess.body.session.accessToken
  log('4 passkey sign-in', { status: sess.status, accessTokenExpires: sess.body.session.accessExpiresAt, refreshTokenExpires: sess.body.session.refreshExpiresAt })

  // 5: vault receives development tokens; the user holds no SOL.
  const vaultAta = await getOrCreateAssociatedTokenAccount(conn, auth, new PublicKey(mint), new PublicKey(vault), true, 'confirmed')
  await mintTo(conn, auth, new PublicKey(mint), vaultAta.address, auth, 100_000_000n, [], { commitment: 'confirmed' })
  const recipient = Keypair.generate().publicKey.toBase58()
  await getOrCreateAssociatedTokenAccount(conn, auth, new PublicKey(mint), new PublicKey(recipient), false, 'confirmed')
  const before = { vaultTokens: await tokens(vault), vaultLamports: await sol(vault), recipientTokens: await tokens(recipient), paymasterLamports: await sol(paymaster) }
  log('5 funded vault', { mint, ...before })
  check(before.vaultLamports === 0, 'user holds no SOL')

  // 6–10: sign a 25 devUSDC payment; the paymaster sponsors it; it confirms.
  const pay: Action = { type: 'transfer_token', tokenProgram: TOKEN, mint, recipient, amount: 25_000_000n, decimals: 6 }
  const payJson = { type: 'transfer_token', tokenProgram: TOKEN, mint, recipient, amount: '25000000', decimals: 6 }
  const req = await signed(pk, token, pay, payJson)
  const sub = await call('POST', '/v1/relay', req, token)
  check(sub.status === 202, `relay ${JSON.stringify(sub.body)}`)
  const job = await waitJob(sub.body.id, token)
  const after = { vaultTokens: await tokens(vault), vaultLamports: await sol(vault), recipientTokens: await tokens(recipient), paymasterLamports: await sol(paymaster) }
  check(job.status === 'confirmed' && after.recipientTokens === '25000000', 'payment confirmed')
  log('6-10 sponsored payment', { jobId: job.id, status: job.status, signature: job.signature, slot: job.slot, feeLamports: job.feeLamports, feeMode: job.feeMode, before, after, paymasterSpent: before.paymasterLamports - after.paymasterLamports })
  check(before.paymasterLamports - after.paymasterLamports === Number(job.feeLamports), 'paymaster paid exactly the recorded fee')

  // 11: the activity feed records it.
  const feed = (await call('GET', '/v1/activity', undefined, token)).body
  log('11 activity', { items: feed.items.map((i: any) => ({ kind: i.kind, signature: i.signature, detail: i.detail })) })
  check(feed.items.some((i: any) => i.signature === job.signature && i.kind === 'transfer_token'), 'activity recorded')

  // 12: a duplicate logical request does not settle twice.
  const dup = await call('POST', '/v1/relay', req, token)
  const dupNewKey = await call('POST', '/v1/relay', { ...req, idempotencyKey: randomUUID() }, token)
  log('12 duplicate request', { sameKey: { status: dup.status, sameJob: dup.body.id === job.id }, newKeySameSignature: { status: dupNewKey.status, code: dupNewKey.body.code }, recipientTokens: await tokens(recipient) })
  check((await tokens(recipient)) === '25000000', 'no double settlement')

  // 13: modified amount or recipient is rejected.
  const req2 = await signed(pk, token, { ...pay, amount: 1_000_000n } as Action, { ...payJson, amount: '1000000' })
  const attacker = Keypair.generate().publicKey.toBase58()
  const modAmount = await call('POST', '/v1/relay', { ...req2, action: { ...req2.action, amount: '75000000' } }, token)
  const modRecipient = await call('POST', '/v1/relay', { ...req2, idempotencyKey: randomUUID(), action: { ...req2.action, recipient: attacker } }, token)
  // 14: a forged passkey assertion is rejected.
  const forged = await call('POST', '/v1/relay', await signed(pk, token, pay, payJson, randomUUID(), true), token)
  const afterRejects = { vaultTokens: await tokens(vault), recipientTokens: await tokens(recipient) }
  log('13-14 rejected tampering', { modifiedAmount: [modAmount.status, modAmount.body.code], modifiedRecipient: [modRecipient.status, modRecipient.body.code], forgedAssertion: [forged.status, forged.body.code], balancesUnchanged: afterRejects })
  check(afterRejects.vaultTokens === after.vaultTokens, 'no funds moved by rejected requests')

  // 15: an exhausted sponsorship cap stops further sponsored execution.
  const used = (await db.query(`select u.tx_count from sponsor_usage u join accounts a on a.id = u.account_id where a.address = $1`, [address])).rows[0].tx_count
  await db.query(`update sponsors set daily_tx_per_user = $1 where is_default`, [used])
  const capped = await call('POST', '/v1/relay', await signed(pk, token, pay, payJson), token)
  await db.query(`update sponsors set daily_tx_per_user = $1 where is_default`, [cfg.SPONSOR_DAILY_TX_PER_USER])
  log('15 sponsorship cap', { capSetTo: used, status: capped.status, code: capped.body.code, cap: capped.body.cap, vaultFeeLamportsOffered: capped.body.vaultFeeLamports, recipientTokens: await tokens(recipient) })
  check(capped.status === 429, 'cap enforced')

  // 16: a second client (same synced credential) retrieves the account and contacts.
  const contactId = randomUUID()
  await call('PUT', `/v1/contacts/${contactId}`, { name: 'Recipient', address: recipient }, token)
  const lch = (await call('POST', '/v1/auth/challenge', { purpose: 'lookup' })).body
  const second = await call('POST', '/v1/accounts/lookup', { challengeId: lch.challengeId, assertion: pk.assert(Buffer.from(lch.challenge, 'base64url')) })
  const contacts = (await call('GET', '/v1/contacts', undefined, second.body.session.accessToken)).body
  log('16 second client', { status: second.status, account: second.body.account, contacts: contacts.contacts.map((c: any) => ({ name: c.name, address: c.address, paidBefore: c.paidBefore })), note: 'Automated reuse of the same credential in a second client context; no physical device sync was tested.' })
  check(second.body.account.address === address && contacts.contacts.length === 1, 'second client sees account and contacts')

  /* ---------------- I. AI-assisted payment preparation, then explicit passkey approval ---------------- */
  const jobsBefore = (await db.query('select count(*)::int as n from relay_jobs')).rows[0].n
  const chat = await call('POST', '/v1/assistant/chat', { messages: [{ role: 'user', content: 'pay Recipient 1 usdc' }] }, second.body.session.accessToken)
  const jobsAfter = (await db.query('select count(*)::int as n from relay_jobs')).rows[0].n
  const proposal = JSON.parse(chat.body.choices[0].message.tool_calls[0].function.arguments)
  check(jobsAfter === jobsBefore, 'the assistant created no transaction')
  const tokenNow = second.body.session.accessToken
  const r1 = await signed(pk, tokenNow, { ...pay, amount: BigInt(proposal.amount * 1e6) } as Action, { ...payJson, amount: String(proposal.amount * 1e6) })
  const approved = await call('POST', '/v1/relay', r1, tokenNow)
  const aiJob = await waitJob(approved.body.id, tokenNow)
  log('I assistant proposes, user approves', { provider: groqLive ? 'Groq (live)' : 'SIMULATED Groq response (no GROQ_API_KEY available)', proposal, proposalOnly: chat.body.proposalOnly, relayJobsCreatedByAssistant: jobsAfter - jobsBefore, userSignedJob: aiJob.id, status: aiJob.status, signature: aiJob.signature, recipientTokens: await tokens(recipient) })
  check(aiJob.status === 'confirmed', 'approved payment confirmed')

  /* ---------------- J. Developer SDK sponsored transaction (real HTTP) ---------------- */
  const { createAppKey } = await import('../src/sponsor/appkeys')
  const sid = (await db.query(`insert into sponsors (name, max_fee_lamports, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app) values ($1, 50000, 25, 100, 500000000) returning id`, [`demo-app-${Date.now()}`])).rows[0].id
  const appKey = (await createAppKey(db, Number(sid), ['relay', 'sponsor:read'], 'demo')).key
  const sdk = new KlyroClient({ apiUrl: BASE, network: 'devnet', appKey, fetch: (i, o) => fetch(i, { ...o, headers: { ...(o?.headers as Record<string, string>), origin: ORIGIN } }) })
  const devPk = new VirtualPasskey()
  const devSigner = { publicKey: devPk.publicKey, credentialId: devPk.credentialId, kind: 'webauthn' as const, sign: async (c: Uint8Array) => devPk.assert(c) }
  const devAcct = await sdk.createAccount(devSigner, policy)
  const devAta = await getOrCreateAssociatedTokenAccount(conn, auth, new PublicKey(mint), new PublicKey(devAcct.account.vault), true, 'confirmed')
  await mintTo(conn, auth, new PublicKey(mint), devAta.address, auth, 10_000_000n, [], { commitment: 'confirmed' })
  const sdkJob = await sdk.relay({ ...pay, amount: 2_000_000n } as Action, devSigner)
  const sdkDone = await sdk.waitForConfirmation(sdkJob.id, { timeoutMs: 60_000, intervalMs: 500 })
  const sdkUsage = await sdk.sponsor.usage()
  log('J SDK sponsored transaction', { account: devAcct.account.address, jobId: sdkDone.id, status: sdkDone.status, signature: sdkDone.signature, feeLamports: sdkDone.feeLamports, sponsorTodayTx: sdkUsage.today.tx_count, vaultLamports: await sol(devAcct.account.vault) })
  check(sdkDone.status === 'confirmed', 'SDK payment confirmed')

  /* ---------------- K. Naira adapter readiness (live rails disabled) ---------------- */
  const naira = await call('GET', '/v1/ngn/onramp/rate?amountUsdc=1000000', undefined, tokenNow)
  const { FixtureLinqAdapter, ensureCustomer, quote } = await import('../src/ngn/ngn')
  const fx = new FixtureLinqAdapter()
  const acctId = Number((await db.query('select id from accounts where address = $1', [address])).rows[0].id)
  await ensureCustomer(ctx, fx, acctId, { firstName: 'Demo', lastName: 'User', email: 'demo@example.test', phone: '+2340000000000' })
  const fxQuote = await quote(ctx, fx, acctId, 'onramp', 10_000_000n)
  log('K naira readiness', { liveRoute: [naira.status, naira.body.code], linqEnabled: cfg.LINQ_ENABLED, fixture: fx.name, fixtureQuote: fxQuote, note: 'SYNTHETIC fixture data. No Linq request was made and no money moved. Linq docs and Solana USDC support are unverified.' })
  check(naira.body.code === 'mainnet_only', 'naira refused off mainnet')

  /* ---------------- F/G. Guardian recovery and old-signer rejection ---------------- */
  const g0 = Keypair.generate()
  const g1 = Keypair.generate()
  const guardians = [g0.publicKey.toBase58(), g1.publicKey.toBase58()]
  const setRec = await call('POST', '/v1/relay', await signed(pk, tokenNow, { type: 'set_recovery', guardians, threshold: 2, timelockSecs: 8 } as Action, { type: 'set_recovery', guardians, threshold: 2, timelockSecs: 8 }), tokenNow)
  const setRecDone = await waitJob(setRec.body.id, tokenNow)
  check(setRecDone.status === 'confirmed', 'guardians set')
  const newDevice = new VirtualPasskey()
  const st = (await call('GET', `/v1/recovery/state?account=${address}`)).body
  const recExp = Math.floor(Date.now() / 1000) + 300
  const initMsg = encodeInitRecoveryMessage({ chainId: st.chainId, programId: st.programId, smartAccount: address, newPublicKey: newDevice.publicKey, kind: 'webauthn', epoch: st.epoch, expiresAt: BigInt(recExp) })
  const opened = await call('POST', '/v1/recovery', { account: address, newSigner: { publicKey: b64url(newDevice.publicKey), kind: 'webauthn', credentialId: newDevice.credentialId }, expiresAt: recExp, assertion: newDevice.assert(sha256(initMsg)) })
  check(opened.status === 201, `recovery opened ${JSON.stringify(opened.body)}`)
  const rid = opened.body.id
  const approveAs = async (g: Keypair) => call('POST', `/v1/recovery/${rid}/approve`, { guardian: g.publicKey.toBase58(), signature: b64url(ed25519.sign(Buffer.from(opened.body.approvalMessage.base64, 'base64'), g.secretKey.slice(0, 32))) })
  const tryExecute = async () => {
    const { blockhash } = await conn.getLatestBlockhash('confirmed')
    const ix = executeRecoveryIx(PROGRAM, address, newDevice.publicKey, paymaster)
    const t = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(paymaster), recentBlockhash: blockhash, instructions: [{ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(ix.data) }] }).compileToLegacyMessage())
    const sim = await conn.simulateTransaction(t, { sigVerify: false, commitment: 'confirmed' })
    return JSON.stringify(sim.value.err)
  }
  const afterOne = await approveAs(g0)
  const earlyOne = await tryExecute()
  const afterTwo = await approveAs(g1)
  const earlyTwo = await tryExecute()
  log('F recovery: rejected before threshold and timelock', { requestId: rid, approvalsAfterOne: afterOne.body.approvals, executeWithOneApproval: earlyOne, approvalsAfterTwo: afterTwo.body.approvals, executableAt: afterTwo.body.executableAt, executeBeforeTimelock: earlyTwo, codes: '6036 ThresholdNotMet, 6037 TimelockActive (hex 0x1794, 0x1795)' })
  let rec = afterTwo.body
  for (let i = 0; i < 60 && rec.status !== 'executed'; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    rec = (await call('GET', `/v1/recovery/${rid}`)).body
  }
  check(rec.status === 'executed', `recovery executed ${JSON.stringify(rec)}`)
  const onchainAfter = (await call('GET', `/v1/recovery/state?account=${address}`)).body
  log('F recovery executed after the timelock', { status: rec.status, executeSignature: rec.signatures.execute, initiateSignature: rec.signatures.initiate, epochAfter: onchainAfter.epoch })

  const oldSession = await call('GET', '/v1/accounts/me', undefined, tokenNow)
  const oldSignIn = await (async () => {
    const c = (await call('POST', '/v1/auth/challenge', { purpose: 'session' })).body
    return call('POST', '/v1/auth/session', { challengeId: c.challengeId, assertion: pk.assert(Buffer.from(c.challenge, 'base64url')) })
  })()
  const nch = (await call('POST', '/v1/auth/challenge', { purpose: 'lookup' })).body
  const newSess = await call('POST', '/v1/accounts/lookup', { challengeId: nch.challengeId, assertion: newDevice.assert(Buffer.from(nch.challenge, 'base64url')) })
  const newTok = newSess.body.session.accessToken
  const oldSigned = await signed(pk, newTok, { ...pay, amount: 1_000_000n } as Action, { ...payJson, amount: '1000000' })
  const oldRelay = await call('POST', '/v1/relay', oldSigned, newTok)
  const vaultBefore = await tokens(vault)
  const newPay = await call('POST', '/v1/relay', await signed(newDevice, newTok, { ...pay, amount: 1_000_000n } as Action, { ...payJson, amount: '1000000' }), newTok)
  const newDone = await waitJob(newPay.body.id, newTok)
  log('G old signer rejected after recovery', { oldSessionStatus: oldSession.status, oldPasskeySignIn: oldSignIn.status, oldPasskeyRelay: [oldRelay.status, oldRelay.body.code], newSignerSignIn: newSess.status, newSignerPayment: newDone.status, newSignerPaymentTx: newDone.signature, vaultTokensBefore: vaultBefore, vaultTokensAfter: await tokens(vault) })
  check(oldSession.status === 401 && oldSignIn.status === 401 && oldRelay.status === 400 && newDone.status === 'confirmed', 'old signer fully rejected, new signer works')

  mkdirSync(join(ROOT, '../docs/evidence'), { recursive: true })
  writeFileSync(join(ROOT, '../docs/evidence/part1-demo.json'), JSON.stringify(evidence, null, 2))
  writeFileSync(join(ROOT, '../docs/evidence/final-demo.json'), JSON.stringify(evidence, null, 2))
  console.log('\n✔ Demonstration passed (A–K). Evidence: docs/evidence/final-demo.json')
} finally {
  server.close()
  await stop()
  await db.end()
  await redis.quit()
}
process.exit(0)
