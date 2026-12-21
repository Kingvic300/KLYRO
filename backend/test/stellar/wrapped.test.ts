import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'
import type { Ctx } from '../../src/configuration/context'

vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async () => 0.5 }))
const { wrapped } = await import('../../src/service/stellar/insights')

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const ctx = { db, log: { error: vi.fn(), warn: vi.fn() }, cfg: {} } as unknown as Ctx
const W = 'C' + 'W'.repeat(55)
const A = 'G' + 'A'.repeat(55)
const B = 'G' + 'B'.repeat(55)
const clear = async () => {
  await db.query('delete from stellar_events where address = $1', [W])
  await db.query('delete from stellar_incoming where address = $1', [W])
}
const send = (at: string, effects: { asset: string; delta: string; counterparty: string }[], tx: string, kind = 'transfer') =>
  db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status, at) values ($1, $2, 'Sent', $3, $4, 'confirmed', $5)`, [W, kind, { effects }, tx, at])

beforeAll(async () => {
  await migrate(db)
  await clear()
  await send('2026-03-02T10:00:00Z', [{ asset: 'USDC', delta: '-20', counterparty: A }], 'w_t1')
  await send('2026-03-09T10:00:00Z', [{ asset: 'USDC', delta: '-5', counterparty: A }], 'w_t2')
  await send('2026-07-01T10:00:00Z', [{ asset: 'XLM', delta: '-10', counterparty: B }], 'w_t3')
  // Last year: not counted.
  await send('2025-12-31T10:00:00Z', [{ asset: 'USDC', delta: '-99', counterparty: B }], 'w_t0')
  // A swap: counted as a swap, never as money in or out.
  await send('2026-05-05T10:00:00Z', [{ asset: 'XLM', delta: '-10', counterparty: 'CROUTER' }, { asset: 'USDC', delta: '+4', counterparty: 'CROUTER' }], 'w_swap', 'swap')
  await db.query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1, 'w_swap', 'USDC', 'CROUTER', '4', '2026-05-05T10:00:00Z')`, [W])
  await db.query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1, 'w_in1', 'USDC', $2, '50', '2026-03-15T10:00:00Z')`, [W, B])
})
afterAll(async () => {
  await clear()
  await db.end()
})

describe('a year in one summary', () => {
  it('adds up money out and in for the year only, and leaves swaps out of both', async () => {
    const r = await wrapped(ctx, W, 2026)
    expect(r.sentUsd).toBe(30) // 20 + 5 USDC + 10 XLM at $0.5
    expect(r.sentCount).toBe(3)
    expect(r.receivedUsd).toBe(50)
    expect(r.receivedCount).toBe(1)
    expect(r.swaps).toBe(1)
    expect(r.people).toBe(2)
    expect(r.topRecipients[0]).toEqual({ address: A, usd: 25, count: 2 })
    expect(r.topSender).toEqual({ address: B, usd: 50, count: 1 })
    expect(r.topSenders).toEqual([{ address: B, usd: 50, count: 1 }])
    expect(r.busiestMonth).toEqual({ month: 2, count: 3 })
    expect(r.biggest?.usd).toBe(20)
    expect(r.firstAt).toBe('2026-03-02T10:00:00.000Z')
  })

  it('is empty for a year with nothing in it', async () => {
    const r = await wrapped(ctx, W, 2027)
    expect(r.sentUsd).toBe(0)
    expect(r.busiestMonth).toBeNull()
    expect(r.biggest).toBeNull()
    expect(r.firstAt).toBeNull()
  })

  it("leaves Klyro's own addresses out of who sent you the most, but still counts the money in", async () => {
    const r = await wrapped(ctx, W, 2026, [B])
    expect(r.receivedUsd).toBe(50)
    expect(r.topSenders).toEqual([])
    expect(r.topSender).toBeNull()
  })
})
