import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'
import type { Ctx } from '../../src/configuration/context'

const NET = 'transparency-test'
vi.mock('../../src/service/stellar/net', async (orig) => ({
  ...(await orig<object>()),
  stellarNet: () => ({ name: NET, factoryId: 'CFACTORY', usdcIssuer: 'GUSDC', paymaster: { publicKey: () => 'GPAYMASTER' } }),
}))
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), view: async () => new Uint8Array([0xab, 0xcd]) }))
vi.mock('../../src/service/stellar/upkeep', async (orig) => ({
  ...(await orig<object>()),
  lastUpkeep: async () => ({ at: '2026-12-21T10:00:00Z', rent: [{ name: 'factory', daysLeft: 120 }], paymaster: { address: 'GPAYMASTER', xlm: '512.5', usdc: '20', lowXlm: false, lowUsdc: false } }),
}))
const { transparency } = await import('../../src/service/stellar/transparency')

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const store = new Map<string, string>()
const redis = { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => void store.set(k, v) }
const ctx = { db, redis, log: { error: vi.fn(), warn: vi.fn() }, cfg: {} } as unknown as Ctx
const W = 'C' + 'T'.repeat(55)

const clear = async () => {
  await db.query('delete from stellar_events where address = $1', [W])
  await db.query('delete from stellar_accounts where address = $1', [W])
}
beforeAll(async () => {
  await migrate(db)
  await clear()
})
afterAll(async () => {
  await clear()
  await db.end()
})

describe('public transparency figures', () => {
  it('counts wallets and payments, and shows the contracts and fee payer', async () => {
    store.clear()
    const before = await transparency(ctx)
    await db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, $2, $3, 'cred')`, [W, NET, Buffer.from([1])])
    await db.query(`insert into stellar_events (address, kind, title, status) values ($1, 'transfer', 'Sent', 'failed')`, [W])
    store.clear()
    const r = (await transparency(ctx))!
    expect(r.wallets.total).toBe(before!.wallets.total + 1)
    expect(r.wallets.last30d).toBe(before!.wallets.last30d + 1)
    expect(r.payments30d.failed).toBe(before!.payments30d.failed + 1)
    expect(r.factory).toBe('CFACTORY')
    expect(r.accountWasm).toBe('abcd')
    expect(r.paymaster).toMatchObject({ address: 'GPAYMASTER', xlm: '512.5', usdc: '20' })
    expect(r.rent).toEqual([{ name: 'factory', daysLeft: 120 }])
  })

  it('names no wallet, and is served from the cache once made', async () => {
    store.clear()
    const r = await transparency(ctx)
    expect(JSON.stringify(r)).not.toContain(W)
    await db.query(`insert into stellar_events (address, kind, title, status) values ($1, 'transfer', 'Sent', 'failed')`, [W])
    expect((await transparency(ctx))!.payments30d.failed).toBe(r!.payments30d.failed)
  })
})
