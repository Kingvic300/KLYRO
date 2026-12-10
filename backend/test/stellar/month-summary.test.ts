import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'
import type { Ctx } from '../../src/configuration/context'

vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async () => 0.5 }))
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  paymasterTransfer: vi.fn(async () => ({ hash: 'refund_tx1' })),
}))
const { monthSummary } = await import('../../src/service/stellar/insights')
const { refundToWallet } = await import('../../src/service/stellar/deposits')

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const ctx = { db, log: { error: vi.fn(), warn: vi.fn() }, cfg: {} } as unknown as Ctx
const W = 'C' + 'M'.repeat(55)
const n = { paymaster: Keypair.random(), usdcSac: 'CUSDC', xlmSac: 'CXLM' } as never
const clear = async () => {
  await db.query('delete from stellar_events where address = $1', [W])
  await db.query('delete from stellar_incoming where address = $1', [W])
}

beforeAll(async () => {
  await migrate(db)
  await clear()
})
afterAll(async () => {
  await clear()
  await db.end()
})

describe('money in for the month', () => {
  it('counts refunds once, and swaps not at all', async () => {
    // A refund of 3 USDC, recorded as it is sent.
    await refundToWallet(ctx, n, 'CUSDC', W, 30_000_000n)
    // The scan sees the same refund under the same key: still once.
    await db.query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1, 'refund_tx1', 'USDC', $2, '3', now()) on conflict do nothing`, [W, (n as { paymaster: Keypair }).paymaster.publicKey()])
    // A swap of 10 XLM for 4.2 USDC, whose pool payment the scan also recorded.
    const swap = { effects: [{ asset: 'XLM', delta: '-10', counterparty: 'CROUTER' }, { asset: 'USDC', delta: '+4', counterparty: 'CROUTER' }] }
    await db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status) values ($1, 'swap', 'Swap', $2, 'swap_tx1', 'confirmed')`, [W, JSON.stringify(swap)])
    await db.query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1, 'swap_tx1', 'USDC', 'CPAIR', '4.2', now())`, [W])
    const s = await monthSummary(ctx, W)
    expect(s.inUsd).toBeCloseTo(3)
    expect(s.inCount).toBe(1)
    expect(s.outUsd).toBe(0)
  })
})
