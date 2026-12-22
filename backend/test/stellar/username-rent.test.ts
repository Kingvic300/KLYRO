/** Username rent against Postgres: an order grants or extends the name by the months paid for. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'
import { GRACE_DAYS, fulfilUsername, live } from '../../src/service/stellar/usernames'
import type { Ctx } from '../../src/configuration/context'

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const ctx = { db, log: { error() {} } } as unknown as Ctx
const A = 'CRENTTESTADDRESS'
// Four characters: a premium name, the only kind that is rented.
const name = `r${Math.random().toString(36).slice(2, 5)}`
const DAY = 86_400_000

async function order(months: number, kind: 'buy' | 'renew') {
  const rid = `rq${Math.random().toString(36).slice(2, 12)}`
  await db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1, 'testnet', 'GPAYMASTER', 'USDC', $2, 'rent', now() + interval '30 minutes')`, [rid, String(months)])
  await db.query(`insert into username_orders (id, address, name, kind, price_usdc, months, request_id) values ($1, $2, $3, $4, $5, $6, $7)`, [`un_${rid}`, A, name, kind, String(months), months, rid])
  return fulfilUsername(ctx, rid, A)
}
const ends = async () => new Date((await db.query('select expires_at from stellar_usernames where name = $1', [name])).rows[0].expires_at).getTime()

beforeAll(() => migrate(db))
afterAll(async () => {
  await db.query('delete from stellar_usernames where name = $1', [name])
  await db.query('delete from username_orders where name = $1', [name])
  await db.query('delete from username_holds where name = $1', [name])
  await db.end()
})

describe('username rent', () => {
  it('grants a month, then a renewal adds three more', async () => {
    expect(await order(1, 'buy')).toMatchObject({ status: 'granted', months: 1 })
    const first = await ends()
    expect(first - Date.now()).toBeGreaterThan(27 * DAY)
    expect(first - Date.now()).toBeLessThan(32 * DAY)
    expect(await order(3, 'renew')).toMatchObject({ status: 'granted', kind: 'renew', months: 3 })
    expect((await ends()) - first).toBeGreaterThan(88 * DAY)
  })

  it('renewing a lapsed name counts from now, and it stays its wallet only for the grace days', async () => {
    expect(GRACE_DAYS).toBe(7)
    await db.query(`update stellar_usernames set expires_at = now() - interval '5 days' where name = $1`, [name])
    expect((await db.query(`select 1 from stellar_usernames where name = $1 and ${live()}`, [name])).rowCount).toBe(1)
    await db.query(`update stellar_usernames set expires_at = now() - interval '8 days' where name = $1`, [name])
    expect((await db.query(`select 1 from stellar_usernames where name = $1 and ${live()}`, [name])).rowCount).toBe(0)
    await db.query(`update stellar_usernames set expires_at = now() - interval '3 days' where name = $1`, [name])
    await order(1, 'renew')
    const left = (await ends()) - Date.now()
    expect(left).toBeGreaterThan(27 * DAY)
    expect(left).toBeLessThan(32 * DAY)
  })

  it('refuses an order for an unsupported number of months', async () => {
    await expect(db.query(`insert into username_orders (id, address, name, kind, price_usdc, months, request_id) values ('un_bad', $1, $2, 'buy', '1', 13, 'none')`, [A, name])).rejects.toThrow()
  })
})
