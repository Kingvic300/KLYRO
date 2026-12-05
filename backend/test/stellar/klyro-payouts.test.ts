import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'
import type { Ctx } from '../../src/configuration/context'

const sent: { to: string; amount: bigint }[] = []
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  paymasterTransfer: vi.fn(async (_n: unknown, _sac: string, to: string, amount: bigint) => (sent.push({ to, amount }), { hash: `tx${sent.length}` })),
}))
vi.mock('../../src/service/stellar/net', async (orig) => ({
  ...(await orig<object>()),
  stellarNet: () => ({ name: 'testnet', usdcIssuer: 'GISSUER', paymaster: Keypair.random() }),
  tokens: () => ({ USDC: { contract: 'CUSDC' }, XLM: { contract: 'CXLM' } }),
}))
const { findKlyroWallet, fundKlyroPayout } = await import('../../src/service/stellar/klyro-payouts')

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const ctx = { db, log: { error: vi.fn(), warn: vi.fn() }, cfg: {} } as unknown as Ctx
const W = 'C' + 'K'.repeat(55)
const APP = 'app_kpotest'
const kp = Keypair.random()
const payout = async (key: string, asset = 'USDC', amount = '5', expires = '1 hour') =>
  (await db.query(`insert into klyro_payouts (id, app_id, network, to_address, asset, amount, idempotency_key, expires_at) values ($1,$2,'testnet',$3,$4,$5,$1, now() + $6::interval) returning *`, [key, APP, W, asset, amount, expires])).rows[0]
const status = async (id: string) => (await db.query('select * from klyro_payouts where id = $1', [id])).rows[0]

beforeAll(async () => {
  await migrate(db)
  await db.query('delete from klyro_payouts where app_id = $1', [APP])
  await db.query('delete from payment_requests where app_id = $1', [APP])
  await db.query('delete from stellar_usernames where address = $1', [W])
  await db.query('delete from stellar_accounts where address = $1', [W])
  await db.query(`insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret) values ($1, 'GOWNER', 'Stake', '{}', $2, 'klyro_test_x', 'whsec_x') on conflict (id) do nothing`, [APP, 'h' + Math.random()])
  await db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', '\\x00', 'c')`, [W])
  await db.query(`insert into stellar_usernames (name, address, expires_at) values ('kpo_tester', $1, now() + interval '1 month')`, [W])
})
afterAll(async () => {
  await db.query('delete from stellar_events where address = $1', [W])
  await db.query('delete from klyro_payouts where app_id = $1', [APP])
  await db.query('delete from payment_requests where app_id = $1', [APP])
  await db.query('delete from stellar_usernames where address = $1', [W])
  await db.query('delete from stellar_accounts where address = $1', [W])
  await db.query('delete from dev_apps where id = $1', [APP])
  await db.end()
})

describe('paying a Klyro user', () => {
  it('finds Klyro wallets by address or username, and nothing else', async () => {
    expect(await findKlyroWallet(ctx, 'testnet', W)).toEqual({ address: W, username: 'kpo_tester' })
    expect(await findKlyroWallet(ctx, 'testnet', '@KPO_tester')).toEqual({ address: W, username: 'kpo_tester' })
    expect(await findKlyroWallet(ctx, 'mainnet', W)).toBeNull()
    expect(await findKlyroWallet(ctx, 'testnet', 'C' + 'Z'.repeat(55))).toBeNull()
  })

  it('delivers the amount and sends back any extra', async () => {
    const o = await payout('kpo_ok1')
    sent.length = 0
    const r = await fundKlyroPayout(ctx, kp, o, { asset: 'USDC', amount: '5.5', from: 'GTREASURY' }, 'dep1')
    expect(r.forwarded).toBe(true)
    expect(sent).toEqual([{ to: W, amount: 50_000_000n }, { to: 'GTREASURY', amount: 5_000_000n }])
    expect(await status('kpo_ok1')).toMatchObject({ status: 'delivered', delivered_tx: 'tx1', deposit_tx: 'dep1' })
    // The same deposit seen again pays nothing more to the user; it goes back to the sender.
    sent.length = 0
    expect((await fundKlyroPayout(ctx, kp, await status('kpo_ok1'), { asset: 'USDC', amount: '5', from: 'GTREASURY' }, 'dep1')).forwarded).toBe(false)
    expect(sent).toEqual([{ to: 'GTREASURY', amount: 50_000_000n }])
  })

  it('sends back too little, the wrong asset, and late deposits', async () => {
    for (const [id, d] of [['kpo_short', { asset: 'USDC' as const, amount: '4.99' }], ['kpo_xlm', { asset: 'XLM' as const, amount: '5' }]] as const) {
      const o = await payout(id)
      sent.length = 0
      expect((await fundKlyroPayout(ctx, kp, o, { ...d, from: 'GTREASURY' }, `dep_${id}`)).forwarded).toBe(false)
      expect(sent).toEqual([{ to: 'GTREASURY', amount: BigInt(Math.round(Number(d.amount) * 1e7)) }])
      expect(await status(id)).toMatchObject({ status: 'failed', refund_tx: 'tx1' })
    }
    const late = await payout('kpo_late', 'USDC', '5', '-1 minute')
    sent.length = 0
    expect((await fundKlyroPayout(ctx, kp, late, { asset: 'USDC', amount: '5', from: 'GTREASURY' }, 'dep_late')).forwarded).toBe(false)
    expect(sent).toEqual([{ to: 'GTREASURY', amount: 50_000_000n }])
  })

  it('a delivered refund adds up on its request, which is refunded once it is all back', async () => {
    await db.query(`insert into payment_requests (id, network, to_address, asset, amount, status, paid_tx, paid_by, paid_amount, app_id) values ('rq_kpo', 'testnet', 'GSHOP', 'USDC', '10', 'paid', 'ptx', $1, '10', $2)`, [W, APP])
    const refund = async (id: string, amount: string) =>
      (await db.query(`insert into klyro_payouts (id, app_id, network, to_address, asset, amount, idempotency_key, request_id, expires_at) values ($1,$2,'testnet',$3,'USDC',$4,$1,'rq_kpo', now() + interval '1 hour') returning *`, [id, APP, W, amount])).rows[0]
    sent.length = 0
    await fundKlyroPayout(ctx, kp, await refund('rfd_1', '4'), { asset: 'USDC', amount: '4', from: 'GSHOP' }, 'd_r1')
    expect(sent).toEqual([{ to: W, amount: 40_000_000n }])
    expect((await db.query(`select status, refunded_amount from payment_requests where id = 'rq_kpo'`)).rows[0]).toEqual({ status: 'paid', refunded_amount: '4' })
    await fundKlyroPayout(ctx, kp, await refund('rfd_2', '6'), { asset: 'USDC', amount: '6', from: 'GSHOP' }, 'd_r2')
    expect((await db.query(`select status, refunded_amount from payment_requests where id = 'rq_kpo'`)).rows[0]).toEqual({ status: 'refunded', refunded_amount: '10' })
  })
})
