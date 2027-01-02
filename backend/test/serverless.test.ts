/**
 * Serverless mode (Vercel): no background workers. A relayed transfer must still reach
 * "confirmed" just from the client polling GET /v1/relay/:id, and the cron tick is secret-gated.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Keypair, PublicKey } from '@solana/web3.js'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { Api, closeCtx, conn, fundSol, newAccount, signedRelay, testCtx } from './helpers'

let ctx: Ctx
let app: ReturnType<typeof createApp>
const SECRET = 'test-cron-secret-0123456789'

beforeAll(async () => {
  ctx = await testCtx({ SERVERLESS: '1', CRON_SECRET: SECRET, GUARDIAN_SIGNER: 'none' })
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

describe('serverless mode', () => {
  it('confirms a relayed transfer from status polling alone (no relay worker)', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 100_000_000)
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient: to, lamports: 5_000_000n }))
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    let job = r.body
    for (let i = 0; i < 80 && job.status !== 'confirmed' && job.status !== 'failed'; i++) {
      await new Promise((res) => setTimeout(res, 250))
      job = (await api.get(`/v1/relay/${r.body.id}`)).body // never calls relayTick
    }
    expect(job.status).toBe('confirmed')
    expect(await conn().getBalance(new PublicKey(to), 'confirmed')).toBe(6_000_000)
  })

  it('runs every worker once from the cron route, and only with the secret', async () => {
    const api = new Api(app)
    expect((await api.get('/v1/cron/tick')).status).toBe(401)
    expect((await api.get('/v1/cron/tick', { authorization: 'Bearer wrong-secret-0000000000' })).status).toBe(401)
    const ok = await api.get('/v1/cron/tick', { authorization: `Bearer ${SECRET}` })
    expect(ok.status).toBe(200)
    // A worker added or removed in workers.ts is added or removed here too, on purpose: some of them move money.
    const workers = ['account-recoveries', 'aml', 'app-receives', 'app-swaps', 'automations', 'bills', 'bridge', 'bridge-in', 'buy-verify', 'cashout', 'cctp', 'cleanup', 'closed-records', 'daily-summary', 'deposits', 'evm-watch', 'giveaways', 'gno-bridge', 'gno-desk', 'heal', 'indexer', 'injective-in', 'ledger', 'moves', 'night-guard', 'notify', 'onramp', 'payments', 'receipts', 'recovery', 'recurring', 'relay', 'sanctions', 'stellar-upkeep', 'stuck', 'treasury', 'unpaid-payouts', 'webhooks']
    expect(ok.body.ran).toEqual(Object.fromEntries(workers.map((w) => [w, 'ok'])))
  })

  it('refuses file-based guardian keys on a serverless host', async () => {
    const { loadConfig } = await import('../src/configuration/config')
    expect(() => loadConfig({ SERVERLESS: '1', GUARDIAN_SIGNER: 'local' })).toThrow(/GUARDIAN_SIGNER=local/)
    expect(() => loadConfig({ VERCEL: '1', GUARDIAN_SIGNER: 'none' })).not.toThrow()
    expect(loadConfig({ NODE_ENV: 'production', KLYRO_ENV: 'development' }).NODE_ENV).toBe('development')
  })
})
