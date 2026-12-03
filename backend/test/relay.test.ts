/**
 * Relayer and paymaster: real relays to the local validator through the HTTP API, plus
 * fault injection (dropped sends, crashes between persist and send, expired blockhashes,
 * DB write failures) to exercise recovery. Funds are checked on-chain before and after.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest'
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js'
import { randomUUID } from 'node:crypto'
import { actionIx, challengeFor, encodeActionMessage, secp256r1Ix, type Action } from '@klyro/sdk/protocol'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { relayTick } from '../src/service/relayer/relayer'
import { buildAndSimulate } from '../src/gateway/solana/tx'
import { toIx } from '../src/gateway/solana/solana'
import { normalizeSignature } from '../src/service/auth/webauthn'
import { decodeB64, sha256 } from '../src/utils/encoding'
import { clearBalanceCache } from '../src/service/sponsor/sponsor'
import { Api, closeCtx, conn, fundSol, fundToken, newAccount, signedRelay, testCtx, tokenBalance, VirtualPasskey } from './helpers'

const MINT = inject('mint')
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const c = conn()
let ctx: Ctx
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  ctx = await testCtx()
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))
beforeEach(() => clearBalanceCache())

async function settle(api: Api, id: string, until: string[] = ['confirmed', 'failed'], ticks = 60) {
  for (let i = 0; i < ticks; i++) {
    const j = await api.get(`/v1/relay/${id}`)
    if (until.includes(j.body.status) && j.body.feeFinal !== false) return j.body
    await relayTick(ctx)
    await new Promise((r) => setTimeout(r, 250))
  }
  return (await api.get(`/v1/relay/${id}`)).body
}

const tokenAction = (recipient: string, amount: bigint): Action => ({ type: 'transfer_token', tokenProgram: TOKEN, mint: MINT, recipient, amount, decimals: 6 })
const bal = (a: string) => c.getBalance(new PublicKey(a), 'confirmed')

async function appSponsor(caps: { perUser?: number; perApp?: number; maxFee?: number; lamports?: string }) {
  const key = `app_${randomUUID()}`
  await ctx.db.query(
    `insert into sponsors (name, api_key_hash, max_fee_lamports, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app) values ($1, sha256($2::bytea), $3, $4, $5, $6)`,
    [key, Buffer.from(key), caps.maxFee ?? 50_000, caps.perUser ?? 25, caps.perApp ?? 1000, caps.lamports ?? '500000000'],
  )
  return key
}

describe('sponsored relay', () => {
  it('confirms a passkey-signed USDC payment for a user with zero SOL, and accounts the fee', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundToken(vault, 50_000_000n)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundToken(recipient, 0n)
    expect(await bal(vault)).toBe(0) // the user holds no SOL at all
    const payer = ctx.chains.devnet!.paymaster!.publicKey.toBase58()
    const p0 = await bal(payer)

    const r = await api.post('/v1/relay', await signedRelay(api, pk, tokenAction(recipient, 12_500_000n)))
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(['submitted', 'queued']).toContain(r.body.status)
    const done = await settle(api, r.body.id)
    expect(done.status).toBe('confirmed')
    expect(done.feeFinal).toBe(true)
    expect(await tokenBalance(recipient)).toBe(12_500_000n)
    expect(await tokenBalance(vault)).toBe(37_500_000n)
    expect(await bal(vault)).toBe(0)
    expect(p0 - (await bal(payer))).toBe(Number(done.feeLamports)) // paymaster paid exactly the recorded fee
    const tx = await c.getTransaction(done.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })
    expect(BigInt(tx!.meta!.fee)).toBe(BigInt(done.feeLamports))
    const usage = await ctx.db.query(`select u.tx_count, u.lamports_reserved, u.lamports_spent from sponsor_usage u join accounts a on a.id = u.account_id where a.vault = $1`, [vault])
    expect(usage.rows[0]).toEqual({ tx_count: 1, lamports_reserved: '0', lamports_spent: done.feeLamports })
    const act = await api.get('/v1/activity')
    expect(act.body.items.find((x: any) => x.signature === done.signature)?.kind).toBe('transfer_token')
  })

  it('is idempotent: same key returns the same job; same key with another body is a conflict; concurrent duplicates execute once', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 200_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundSol(recipient, 1_000_000)
    const req = await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 10_000_000n })
    const results = await Promise.all(Array.from({ length: 5 }, () => api.post('/v1/relay', req)))
    const ids = new Set(results.map((x) => x.body.id))
    expect(results.every((x) => x.status === 202 || x.status === 200), JSON.stringify(results.map((x) => x.body))).toBe(true)
    expect(ids.size).toBe(1)
    const done = await settle(api, results[0].body.id)
    expect(done.status).toBe('confirmed')
    expect(await bal(recipient)).toBe(11_000_000) // moved exactly once

    const again = await api.post('/v1/relay', req)
    expect(again.status).toBe(200)
    expect(again.body.id).toBe(done.id)
    const conflict = await api.post('/v1/relay', { ...req, action: { ...req.action, lamports: '20000000' } })
    expect(conflict.status).toBe(409)
    expect(conflict.body.code).toBe('idempotency_conflict')
    // The same signed action under a new key: refused by nonce (already executed), no second transfer.
    const newKey = await api.post('/v1/relay', { ...req, idempotencyKey: randomUUID() })
    expect(newKey.status).toBe(409)
    expect(newKey.body.code).toBe('nonce_mismatch')
    expect(await bal(recipient)).toBe(11_000_000)
  })

  it('refuses a payment whose amount or recipient differs from what the passkey signed', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    const attacker = Keypair.generate().publicKey.toBase58()
    const req = await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 10_000_000n })
    const amount = await api.post('/v1/relay', { ...req, action: { ...req.action, lamports: '90000000' } })
    const to = await api.post('/v1/relay', { ...req, idempotencyKey: randomUUID(), action: { ...req.action, recipient: attacker } })
    const forged = await api.post('/v1/relay', { ...req, idempotencyKey: randomUUID(), assertion: new VirtualPasskey().assert(new Uint8Array(32)) })
    for (const r of [amount, to, forged]) {
      expect(r.status).toBe(400)
      expect(r.body.code).toBe('signature_mismatch')
    }
    expect(await bal(vault)).toBe(100_000_000)
    expect(await bal(attacker)).toBe(0)
    expect((await ctx.db.query('select count(*)::int as n from relay_jobs j join accounts a on a.id = j.account_id where a.vault = $1', [vault])).rows[0].n).toBe(0)
  })

  it('rejects unsupported action types, stale nonces, expired actions and a failing simulation without spending', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    const recipient = Keypair.generate().publicKey.toBase58()
    const payer = ctx.chains.devnet!.paymaster!.publicKey.toBase58()
    const p0 = await bal(payer)
    const arbitrary = await api.post('/v1/relay', { ...(await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 1n })), action: { type: 'execute', instructions: [] } })
    expect(arbitrary.status).toBe(400)
    const stale = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 1_000n }, { nonce: 7n }))
    expect([stale.status, stale.body.code]).toEqual([409, 'nonce_mismatch'])
    const expired = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 1_000n }, { expiresAt: Math.floor(Date.now() / 1000) - 1 }))
    expect([expired.status, expired.body.code]).toEqual([400, 'action_expired'])
    // Vault is empty: simulation fails, nothing is reserved or paid.
    const sim = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 50_000_000n }))
    expect([sim.status, sim.body.code]).toEqual([400, 'simulation_failed'])
    expect(await bal(payer)).toBe(p0)
    const usage = await ctx.db.query('select count(*)::int as n from sponsor_usage u join accounts a on a.id = u.account_id where a.vault = $1', [vault])
    expect(usage.rows[0].n).toBe(0)
  })

  it('refuses a second, different action for a nonce already in flight (no paying for doomed transactions)', async () => {
    const api = new Api(app)
    const { pk } = await newAccount(api)
    const drop = ctx.chains.devnet!.conn.sendRawTransaction
    ctx.chains.devnet!.conn.sendRawTransaction = async () => {
      throw new Error('simulated RPC outage')
    }
    try {
      const policy = { solPerTx: 1n, solDaily: 2n, tokenMint: MINT, tokenPerTx: 1n, tokenDaily: 2n }
      const a = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_policy', policy }))
      const b = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_policy', policy: { ...policy, solDaily: 3n } }))
      expect(a.status).toBe(202)
      expect([b.status, b.body.code]).toEqual([409, 'nonce_mismatch'])
    } finally {
      ctx.chains.devnet!.conn.sendRawTransaction = drop
    }
  })
})

describe('paymaster caps', () => {
  it('enforces the daily per-user cap and offers the user-signed vault-fee fallback', async () => {
    const key = await appSponsor({ perUser: 1 })
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundSol(recipient, 1_000_000)
    const first = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 1_000_000n }), { 'x-klyro-app-key': key })
    expect(first.status).toBe(202)
    expect((await settle(api, first.body.id)).status).toBe('confirmed')
    const second = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 1_000_000n }), { 'x-klyro-app-key': key })
    expect([second.status, second.body.code, second.body.cap]).toEqual([429, 'sponsor_cap_reached', 'user'])
    expect(Number(second.body.vaultFeeLamports)).toBeGreaterThan(0)

    // Fallback: the user signs a vault fee; the program pays it to the fee payer from the vault.
    const v0 = await bal(vault)
    const fee = BigInt(second.body.vaultFeeLamports)
    const viaVault = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 1_000_000n }, { vaultFee: fee }), { 'x-klyro-app-key': key })
    expect(viaVault.status, JSON.stringify(viaVault.body)).toBe(202)
    expect(viaVault.body.feeMode).toBe('vault')
    expect((await settle(api, viaVault.body.id)).status).toBe('confirmed')
    expect(await bal(vault)).toBe(v0 - 1_000_000 - Number(fee))
  })

  it('enforces the app-wide cap under concurrent reservations from many users', async () => {
    const key = await appSponsor({ perApp: 3 })
    const users = await Promise.all(Array.from({ length: 6 }, async () => {
      const api = new Api(app)
      const { pk } = await newAccount(api)
      return { api, pk }
    }))
    const policy = { solPerTx: 1n, solDaily: 2n, tokenMint: MINT, tokenPerTx: 1n, tokenDaily: 2n }
    const reqs = await Promise.all(users.map((u) => signedRelay(u.api, u.pk, { type: 'set_policy', policy })))
    const res = await Promise.all(users.map((u, i) => u.api.post('/v1/relay', reqs[i], { 'x-klyro-app-key': key })))
    expect(res.filter((r) => r.status === 202)).toHaveLength(3)
    expect(res.filter((r) => r.status === 429 && r.body.cap === 'app')).toHaveLength(3)
    const daily = await ctx.db.query(`select d.tx_count from sponsor_daily d join sponsors s on s.id = d.sponsor_id where s.name = $1`, [key])
    expect(daily.rows[0].tx_count).toBe(3)
  })

  it('refuses when the fee would exceed the sponsor per-transaction cap', async () => {
    const key = await appSponsor({ maxFee: 5_000 })
    const api = new Api(app)
    const { pk } = await newAccount(api)
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_policy', policy: { solPerTx: 1n, solDaily: 2n, tokenMint: MINT, tokenPerTx: 1n, tokenDaily: 2n } }), { 'x-klyro-app-key': key })
    expect([r.status, r.body.code]).toEqual([400, 'sponsor_cap_reached'])
  })

  it('refuses to sponsor when the paymaster float is exhausted', async () => {
    const low = await testCtx({ PAYMASTER_MIN_BALANCE_LAMPORTS: '999000000000000' })
    const lowApp = createApp(low)
    const api = new Api(app)
    const { pk } = await newAccount(api)
    const req = await signedRelay(api, pk, { type: 'set_policy', policy: { solPerTx: 1n, solDaily: 2n, tokenMint: MINT, tokenPerTx: 1n, tokenDaily: 2n } })
    const r = await new Api(lowApp, api.token).post('/v1/relay', req)
    expect([r.status, r.body.code]).toEqual([503, 'paymaster_unavailable'])
    await closeCtx(low)
  })

  it('never signs a transaction that would debit the paymaster beyond the fee (malicious instruction)', async () => {
    const chain = ctx.chains.devnet!
    const thief = Keypair.generate().publicKey
    const steal = SystemProgram.transfer({ fromPubkey: chain.paymaster!.publicKey, toPubkey: thief, lamports: 100_000_000 })
    const r = await buildAndSimulate(chain, [steal], { maxFee: 50_000n, payerAllowance: 0n, maxPriorityMicroLamports: 0 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('unauthorized_payer_debit')
    const big = new TransactionInstruction({ programId: SystemProgram.programId, keys: [], data: Buffer.alloc(1300) })
    const r2 = await buildAndSimulate(chain, [big], { maxFee: 50_000n, payerAllowance: 0n, maxPriorityMicroLamports: 0 })
    expect(r2.ok ? 'ok' : r2.code).toBe('tx_too_large')
  })
})

describe('failure recovery', () => {
  it('recovers a transaction that was persisted but never sent (RPC timeout / crash before submission)', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundSol(recipient, 1_000_000)
    const chain = ctx.chains.devnet!
    const send = chain.conn.sendRawTransaction
    chain.conn.sendRawTransaction = async () => {
      throw new Error('ETIMEDOUT')
    }
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 5_000_000n }))
    chain.conn.sendRawTransaction = send
    expect(r.status).toBe(202)
    expect(r.body.status).toBe('queued')
    expect(r.body.internalStatus).toBe('signed')
    // A "restarted worker" (fresh context, same database) finds the signed bytes and finishes the job.
    const fresh = await testCtx()
    for (let i = 0; i < 40 && (await api.get(`/v1/relay/${r.body.id}`)).body.status !== 'confirmed'; i++) {
      await relayTick(fresh)
      await new Promise((x) => setTimeout(x, 250))
    }
    await closeCtx(fresh)
    const done = (await api.get(`/v1/relay/${r.body.id}`)).body
    expect(done.status).toBe('confirmed')
    expect(done.attempts).toBe(1)
    expect(await bal(recipient)).toBe(6_000_000)
  })

  it('retries with a fresh blockhash only after proving the first attempt cannot land, and settles once', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundSol(recipient, 1_000_000)
    const chain = ctx.chains.devnet!
    const send = chain.conn.sendRawTransaction
    chain.conn.sendRawTransaction = async () => {
      throw new Error('dropped')
    }
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 3_000_000n }))
    // Expire attempt 1 (never broadcast) and keep the network dropping it.
    await ctx.db.query('update relay_attempts set last_valid_block_height = 0 where job_id = $1', [r.body.id])
    await relayTick(ctx) // proves expiry, sees nonce unchanged, builds attempt 2 (also dropped)
    chain.conn.sendRawTransaction = send
    const done = await settle(api, r.body.id)
    expect(done.status).toBe('confirmed')
    expect(done.attempts).toBe(2)
    expect(await bal(recipient)).toBe(4_000_000) // exactly once
    const at = await ctx.db.query('select attempt, status from relay_attempts where job_id = $1 order by attempt', [r.body.id])
    expect(at.rows).toEqual([{ attempt: 1, status: 'dropped' }, { attempt: 2, status: 'landed' }])
  })

  it('reports an unknown outcome as uncertain, never as failed', async () => {
    const api = new Api(app)
    const { pk, vault, address } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundSol(recipient, 1_000_000)
    const chain = ctx.chains.devnet!
    const send = chain.conn.sendRawTransaction
    chain.conn.sendRawTransaction = async () => {
      throw new Error('dropped')
    }
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 2_000_000n }))
    chain.conn.sendRawTransaction = send
    // Someone else uses the same nonce directly on-chain (e.g. another relayer), then our attempt expires unsent.
    const me = (await api.get('/v1/accounts/me')).body
    const env = { chainId: 3, programId: inject('programId'), smartAccount: address, signer: pk.publicKey, nonce: BigInt(me.nonce), expiresAt: BigInt(Math.floor(Date.now() / 1000) + 300), vaultFee: 0n, action: { type: 'transfer_sol', recipient, lamports: 1n } as Action }
    const a = pk.assert(Buffer.from(challengeFor(encodeActionMessage(env)), 'base64url'), { raw: true })
    const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
    const { buildAndSimulate: b, signAsPayer } = await import('../src/gateway/solana/tx')
    const built = await b(chain, [secp256r1Ix(pk.publicKey, normalizeSignature(decodeB64(a.signature))!, proof.authenticatorData, proof.clientDataJSON), actionIx(env, 0, proof, chain.paymaster!.publicKey.toBase58())].map(toIx), { maxFee: 50_000n, payerAllowance: 0n, maxPriorityMicroLamports: 0 })
    if (!built.ok) throw new Error(built.error)
    const signed = await signAsPayer(chain, built.built.tx)
    await c.confirmTransaction(await c.sendRawTransaction(signed.raw), 'confirmed')
    await ctx.db.query('update relay_attempts set last_valid_block_height = 0 where job_id = $1', [r.body.id])
    await relayTick(ctx)
    const j = (await api.get(`/v1/relay/${r.body.id}`)).body
    expect(j.internalStatus).toBe('unknown')
    expect(j.status).toBe('submitted')
    expect(j.uncertain).toBe(true)
    expect(await bal(recipient)).toBe(1_000_001) // our 2_000_000 transfer never executed
  })

  it('charges the real fee of a transaction that landed but failed, and does not refund it', async () => {
    const api = new Api(app)
    const { pk, vault, address } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundSol(recipient, 1_000_000)
    const chain = ctx.chains.devnet!
    const send = chain.conn.sendRawTransaction
    let held: Buffer | null = null
    chain.conn.sendRawTransaction = async (raw: Buffer | Uint8Array | number[]) => {
      held = Buffer.from(raw as Uint8Array)
      throw new Error('held back')
    }
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 2_000_000n }))
    chain.conn.sendRawTransaction = send
    // Consume the nonce first with another action, then let the held transaction land: it fails on-chain (BadNonce).
    const me = (await api.get('/v1/accounts/me')).body
    const env = { chainId: 3, programId: inject('programId'), smartAccount: address, signer: pk.publicKey, nonce: BigInt(me.nonce), expiresAt: BigInt(Math.floor(Date.now() / 1000) + 300), vaultFee: 0n, action: { type: 'transfer_sol', recipient, lamports: 1n } as Action }
    const a = pk.assert(Buffer.from(challengeFor(encodeActionMessage(env)), 'base64url'), { raw: true })
    const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
    const { buildAndSimulate: b, signAsPayer } = await import('../src/gateway/solana/tx')
    const built = await b(chain, [secp256r1Ix(pk.publicKey, normalizeSignature(decodeB64(a.signature))!, proof.authenticatorData, proof.clientDataJSON), actionIx(env, 0, proof, chain.paymaster!.publicKey.toBase58())].map(toIx), { maxFee: 50_000n, payerAllowance: 0n, maxPriorityMicroLamports: 0 })
    if (!built.ok) throw new Error(built.error)
    await c.confirmTransaction(await c.sendRawTransaction((await signAsPayer(chain, built.built.tx)).raw), 'confirmed')
    await c.sendRawTransaction(held!, { skipPreflight: true })
    const done = await settle(api, r.body.id)
    expect(done.status).toBe('failed')
    expect(done.errorCode).toBe('transaction_failed')
    expect(Number(done.feeLamports)).toBeGreaterThan(0)
    const usage = await ctx.db.query(`select u.lamports_spent, u.lamports_reserved from sponsor_usage u join accounts a on a.id = u.account_id where a.address = $1`, [address])
    expect(usage.rows[0]).toEqual({ lamports_spent: done.feeLamports, lamports_reserved: '0' })
    expect(await bal(recipient)).toBe(1_000_001)
  })

  it('finishes the job when the database write after sending fails', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const recipient = Keypair.generate().publicKey.toBase58()
    await fundSol(recipient, 1_000_000)
    const query = ctx.db.query.bind(ctx.db)
    ;(ctx.db as any).query = (sql: any, ...rest: any[]) => {
      if (typeof sql === 'string' && sql.startsWith(`update relay_attempts set status = 'sent'`)) return Promise.reject(new Error('connection terminated'))
      return query(sql, ...rest)
    }
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient, lamports: 4_000_000n }))
    ;(ctx.db as any).query = query
    expect(r.status).toBe(202)
    const done = await settle(api, r.body.id)
    expect(done.status).toBe('confirmed')
    expect(await bal(recipient)).toBe(5_000_000)
  })
})

describe('sha256 sanity', () => {
  it('uses the same hash as the program for the challenge', () => {
    expect(Buffer.from(sha256('abc')).toString('hex')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})
