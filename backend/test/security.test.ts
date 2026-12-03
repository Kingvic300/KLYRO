/** Regression tests for findings of the Part 1 security review (docs/SECURITY_REVIEW.md). */
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest'
import { PublicKey } from '@solana/web3.js'
import { randomUUID } from 'node:crypto'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { buildAndSimulate } from '../src/gateway/solana/tx'
import { signPersistSend, FAILED_LANDED_PER_DAY } from '../src/service/relayer/relayer'
import { Api, closeCtx, derive, newAccount, register, signedRelay, testCtx, VirtualPasskey } from './helpers'

const MINT = inject('mint')
const policy = { solPerTx: 1n, solDaily: 2n, tokenMint: MINT, tokenPerTx: 1n, tokenDaily: 2n }
let ctx: Ctx
let app: ReturnType<typeof createApp>
beforeAll(async () => {
  ctx = await testCtx()
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

describe('security regressions', () => {
  it('SR-1: sponsored account creation is charged to the sponsor budget and refused when it is used up', async () => {
    const key = `app_${randomUUID()}`
    await ctx.db.query(
      `insert into sponsors (name, api_key_hash, max_fee_lamports, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app) values ($1, sha256($2::bytea), 50000, 25, 1000, 12000000)`,
      [key, Buffer.from(key)],
    )
    const api = new Api(app)
    const first = await register(api, new VirtualPasskey(), { headers: { 'x-klyro-app-key': key } })
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const d = await ctx.db.query(`select d.tx_count, d.lamports_reserved, d.lamports_spent from sponsor_daily d join sponsors s on s.id = d.sponsor_id where s.name = $1`, [key])
    expect(d.rows[0].tx_count).toBe(1)
    expect(d.rows[0].lamports_reserved).toBe('0')
    expect(Number(d.rows[0].lamports_spent)).toBeGreaterThan(1_000_000) // fee + rent actually paid
    const pk = new VirtualPasskey()
    const second = await register(api, pk, { headers: { 'x-klyro-app-key': key } })
    expect([second.status, second.body.code]).toEqual([429, 'sponsor_cap_reached'])
    expect(await ctx.chains.devnet!.conn.getAccountInfo(new PublicKey(derive(pk).address))).toBeNull()
  })

  it('SR-2: relaying pauses for an account whose transactions keep landing and failing', async () => {
    const api = new Api(app)
    const { pk, address } = await newAccount(api)
    const { rows } = await ctx.db.query('select id from accounts where address = $1', [address])
    for (let i = 0; i < FAILED_LANDED_PER_DAY; i++) {
      await ctx.db.query(
        `insert into relay_jobs (id, account_id, network, kind, idempotency_key, request_hash, message_hash, action_type, action, nonce, credential_id, status, fee_mode, error_code)
         values ($1,$2,'devnet','action',$3,'\\x00','\\x00','transfer_sol','{}',$4,'x','failed','vault','transaction_failed')`,
        [randomUUID(), rows[0].id, `burn-${randomUUID()}`, 1000 + i],
      )
    }
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_policy', policy }, { vaultFee: 20_000n }))
    expect([r.status, r.body.code, r.body.cap]).toEqual([429, 'sponsor_cap_reached', 'failed_transactions'])
  })

  it('SR-3: a job the worker already closed is never resurrected and sent', async () => {
    const api = new Api(app)
    const { pk } = await newAccount(api)
    const chain = ctx.chains.devnet!
    const send = chain.conn.sendRawTransaction
    let sent = 0
    chain.conn.sendRawTransaction = async () => {
      sent++
      throw new Error('dropped')
    }
    try {
      const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_policy', policy }))
      expect(r.status).toBe(202)
      await ctx.db.query(`update relay_jobs set status = 'failed', error_code = 'interrupted' where id = $1`, [r.body.id])
      const built = await buildAndSimulate(chain, [], { maxFee: 50_000n, payerAllowance: 0n, maxPriorityMicroLamports: 0 })
      if (!built.ok) throw new Error(built.error)
      sent = 0
      await expect(signPersistSend(ctx, chain, r.body.id, 2, built.built)).rejects.toThrow(/closed/)
      expect(sent).toBe(0)
      const at = await ctx.db.query('select count(*)::int as n from relay_attempts where job_id = $1', [r.body.id])
      expect(at.rows[0].n).toBe(1)
    } finally {
      chain.conn.sendRawTransaction = send
    }
  })

  it('SR-4: re-checking contact names is rate-limited per account', async () => {
    const api = new Api(app)
    await newAccount(api)
    const codes: number[] = []
    for (let i = 0; i < 8; i++) codes.push((await api.get('/v1/contacts?checkNames=1')).status)
    expect(codes.slice(0, 6).every((c) => c === 200)).toBe(true)
    expect(codes.slice(6)).toEqual([429, 429])
  })
})
