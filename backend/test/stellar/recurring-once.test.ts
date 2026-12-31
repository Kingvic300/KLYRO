/** Scheduled payments: each one goes out once, on its own day, even when the answer to the last one never came. */
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ctx } from '../../src/configuration/context'
import { closeCtx, testCtx } from '../helpers'

const net = vi.hoisted(() => ({ name: 'testnet', usdcSac: 'CUSDC', xlmSac: 'CXLM', passphrase: 'p', paymaster: { publicKey: () => 'GPAY' } }))
/** How the network takes the next payment: lands, is refused before it is signed, or is sent and never answers. */
const net2 = vi.hoisted(() => ({ mode: 'ok' as 'ok' | 'refused' | 'silent', sent: [] as string[], owed: 0 }))
vi.mock('../../src/service/stellar/net', async (o) => ({ ...(await o<object>()), stellarNet: () => net, tokens: () => ({ USDC: { contract: 'CUSDC' }, XLM: { contract: 'CXLM' } }) }))
vi.mock('../../src/service/stellar/actions', async (o) => ({ ...(await o<object>()), build: () => ({ contract: 'C', fn: 'transfer', args: [] }), effects: () => [] }))
vi.mock('../../src/service/stellar/secrets', async (o) => ({ ...(await o<object>()), decryptSecret: () => Keypair.random().secret() }))
vi.mock('../../src/service/stellar/wallet', async (o) => ({ ...(await o<object>()), changeFeesOwed: async () => void net2.owed++ }))
vi.mock('../../src/service/stellar/core', async (o) => ({
  ...(await o<object>()),
  prepare: async () => ({ payload: Buffer.alloc(32) }),
  submit: async (_n: unknown, _p: unknown, _s: unknown, _f: unknown, onSigned: (h: string, t: number) => Promise<void>) => {
    if (net2.mode === 'refused') throw new Error('simulation failed: resulting balance is not within the allowed range')
    const hash = `h-${randomUUID()}`
    await onSigned(hash, Math.floor(Date.now() / 1000) + 60)
    net2.sent.push(hash)
    if (net2.mode === 'silent') throw new Error('timeout')
    chain[hash] = true
    return { hash, ledger: 1, feeCharged: '100' }
  },
}))
const { recurringTick } = await import('../../src/service/stellar/recurring')
const { healTick } = await import('../../src/service/stellar/payouts')

/** What Horizon says about each hash, and how far it has read. */
let chain: Record<string, boolean> = {}
let readTo = Date.now()
const horizon = (async (url: string) => {
  const hash = String(url).split('/transactions/')[1]
  if (!hash) return Response.json({ history_latest_ledger_closed_at: new Date(readTo).toISOString() })
  return hash in chain ? Response.json({ successful: chain[hash] }) : new Response('', { status: 404 })
}) as unknown as typeof fetch

const WALLET = `C${'R'.repeat(55)}`
const APP = 'app_recurringonce'
const DAY = 86_400
let ctx: Ctx
const clean = async () => {
  await ctx.db.query('delete from app_schedules where app_id = $1', [APP])
  await ctx.db.query('delete from stellar_recurring where address = $1', [WALLET])
  await ctx.db.query(`delete from payouts where key like 'recurring:%'`)
}
beforeAll(async () => {
  ctx = await testCtx({}, { fetch: horizon })
  await ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', $2, 'rec-cred') on conflict do nothing`, [WALLET, Buffer.alloc(33, 9)])
  await ctx.db.query(`insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret) values ($1, 'G', 'Rec', '{}', $1, 'k', 'whsec') on conflict do nothing`, [APP])
})
afterAll(async () => {
  await clean()
  await ctx.db.query('delete from dev_apps where id = $1', [APP])
  await ctx.db.query('delete from stellar_accounts where address = $1', [WALLET])
  await closeCtx(ctx)
})
beforeEach(async () => {
  await clean()
  ;[chain, readTo, net2.mode, net2.sent, net2.owed] = [{}, Date.now(), 'ok', [], 0]
})

/** A daily payment that was due `late` seconds ago, with a key that lasts `days` more days. */
async function schedule({ late = 10, days = 20 } = {}) {
  const id = randomUUID()
  await ctx.db.query(
    `insert into stellar_recurring (id, address, to_address, asset, amount, every_secs, next_at, ends_at, session_public, session_secret_enc) values ($1,$2,'GPAYEE','USDC','5',$3, now() - make_interval(secs => $4), now() + make_interval(secs => $5), 'G', 'enc')`,
    [id, WALLET, DAY, late, days * DAY],
  )
  return id
}
const get = async (id: string) => (await ctx.db.query('select *, extract(epoch from next_at - now())::float as wait from stellar_recurring where id = $1', [id])).rows[0]
const dueNow = (id: string) => ctx.db.query('update stellar_recurring set next_at = now() where id = $1', [id])
const heal = async () => {
  await ctx.db.query(`update payouts set updated_at = now() - interval '10 minutes' where key like 'recurring:%'`)
  await healTick(ctx)
}

describe('a scheduled payment', () => {
  it('keeps its own day, however late one was paid', async () => {
    const [soon, late] = [await schedule({ late: 3600 }), await schedule({ late: 2.5 * DAY })]
    await recurringTick(ctx)
    // An hour late: the next is 23 hours away. Two and a half days late: one payment, not three.
    expect((await get(soon)).wait / 3600).toBeCloseTo(23, 1)
    expect((await get(late)).wait / 3600).toBeCloseTo(12, 1)
    expect([(await get(soon)).runs, (await get(late)).runs, net2.sent.length]).toEqual([1, 1, 2])
    expect((await get(soon)).slot_at).toBeNull()
  })

  it('is not sent again while nobody knows if it went out, and is counted once when it did', async () => {
    const id = await schedule()
    net2.mode = 'silent'
    await recurringTick(ctx)
    await dueNow(id)
    net2.mode = 'ok'
    await recurringTick(ctx)
    await heal()
    expect(net2.sent).toHaveLength(1)
    expect(await get(id)).toMatchObject({ runs: 0, last_error: 'Checking whether the last payment went out.' })
    chain[net2.sent[0]] = true
    await heal()
    await heal()
    expect(await get(id)).toMatchObject({ runs: 1, last_tx: net2.sent[0], last_error: null })
    expect((await get(id)).wait / 3600).toBeCloseTo(24, 1)
    await recurringTick(ctx)
    expect([net2.sent.length, net2.owed]).toEqual([1, 1])
  })

  it('is sent again only once it can no longer go out', async () => {
    const id = await schedule()
    net2.mode = 'silent'
    await recurringTick(ctx)
    readTo = Date.now() + 600_000
    net2.mode = 'ok'
    await heal()
    expect(await get(id)).toMatchObject({ runs: 0, last_error: null })
    await recurringTick(ctx)
    expect(net2.sent).toHaveLength(2)
    expect(await get(id)).toMatchObject({ runs: 1, last_tx: net2.sent[1] })
  })

  it('stopped while Klyro checks is counted if it went out, and never sent again', async () => {
    const [went, not] = [await schedule(), await schedule()]
    net2.mode = 'silent'
    await recurringTick(ctx)
    await ctx.db.query(`update stellar_recurring set active = false, session_secret_enc = '' where address = $1`, [WALLET])
    const { rows } = await ctx.db.query('select hash from payouts where key = $1', [`recurring:${went}`])
    chain[rows[0].hash] = true
    readTo = Date.now() + 600_000
    net2.mode = 'ok'
    await heal()
    await recurringTick(ctx)
    expect([(await get(went)).runs, (await get(not)).runs, net2.sent.length]).toEqual([1, 0, 2])
    expect((await get(not)).active).toBe(false)
  })

  it('refused before it was sent waits an hour, then returns to its own day', async () => {
    const id = await schedule()
    net2.mode = 'refused'
    await recurringTick(ctx)
    expect(await get(id)).toMatchObject({ runs: 0, active: true })
    expect((await get(id)).last_error).toBeTruthy()
    expect((await get(id)).wait / 60).toBeCloseTo(60, 0)
    await dueNow(id)
    net2.mode = 'ok'
    await recurringTick(ctx)
    expect(await get(id)).toMatchObject({ runs: 1, last_error: null })
    expect((await get(id)).wait / 3600).toBeCloseTo(24, 1)
  })

  it('finishes after the last one, with no error', async () => {
    const id = await schedule({ days: 0.5 })
    await recurringTick(ctx)
    expect(await get(id)).toMatchObject({ runs: 1, active: false, session_secret_enc: '', last_error: null })
  })

  it('tells the app when the answer comes later', async () => {
    const id = await schedule()
    await ctx.db.query(`insert into app_schedules (id, app_id, idempotency_key, to_address, asset, amount, every_secs, payments, label, approve_by, status, address, recurring_id) values ($1,$2,$1,'GPAYEE','USDC','5',$3,1,'Gym', now(), 'active', $4, $5)`, [`sch_${id}`, APP, DAY, WALLET, id])
    net2.mode = 'silent'
    await recurringTick(ctx)
    chain[net2.sent[0]] = true
    await heal()
    expect((await ctx.db.query('select status, runs, last_tx from app_schedules where recurring_id = $1', [id])).rows[0]).toEqual({ status: 'completed', runs: 1, last_tx: net2.sent[0] })
    expect(await get(id)).toMatchObject({ active: false, session_secret_enc: '' })
  })
})
