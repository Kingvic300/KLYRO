/** The admin's developer page: wallets made in a developer's apps are counted and listed under that developer only. */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Ctx } from '../../src/configuration/context'
import { browse } from '../../src/service/admin/browse'
import { developers } from '../../src/service/admin/developers'
import { closeCtx, testCtx } from '../helpers'

let ctx: Ctx
const APPS = ['adev_a', 'adev_b', 'adev_same1', 'adev_same2']
const WALLETS = ['CADEVONE', 'CADEVTWO', 'CADEVOLD', 'CADEVPLAIN', 'CADEVTIE']
const clean = async () => {
  await ctx.db.query('delete from stellar_accounts where address = any($1)', [WALLETS])
  await ctx.db.query('delete from dev_apps where id = any($1)', [APPS])
}
const wallet = (address: string, app: string | null, days = 0) =>
  ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id, app_id, created_at) values ($1, 'testnet', $2, $1, $3, now() - make_interval(days => $4))`, [address, Buffer.from(address), app, days])
const label = (address: string, text: string) => ctx.db.query('insert into stellar_devices (address, public_key, credential_id, label) values ($1, $2, $1, $3)', [address, Buffer.from(address), text])

beforeAll(async () => {
  ctx = await testCtx()
  await clean()
  for (const [id, owner, name] of [['adev_a', 'CADEVOWNER1', 'Alpha pay'], ['adev_b', 'CADEVOWNER2', 'Beta pay'], ['adev_same1', 'CADEVOWNER2', 'Twin'], ['adev_same2', 'CADEVOWNER1', 'Twin']])
    await ctx.db.query(`insert into dev_apps (id, owner, name, key_hash, key_prefix, webhook_secret) values ($1, $2, $3, $1, 'klyro_live_x', 's')`, [id, owner, name])
  await wallet('CADEVONE', 'adev_a')
  await wallet('CADEVTWO', 'adev_a', 60)
  await ctx.db.query(`insert into dev_usage (app_id, day, metric, count) values ('adev_a', current_date, 'call', 7), ('adev_a', current_date - 40, 'call', 9)`)
})
afterAll(async () => {
  await clean()
  await closeCtx(ctx)
})

describe('wallets under a developer', () => {
  it('counts them, the recent ones apart, with calls for 30 days', async () => {
    const { items } = (await developers(ctx)) as unknown as { items: { owner: string; apps: { id: string; calls: { n: number }[] }[] }[] }
    const app = items.find((x) => x.owner === 'CADEVOWNER1')!.apps.find((a) => a.id === 'adev_a')!
    expect(app).toMatchObject({ wallets: 2, wallets30: 1 })
    expect(app.calls.map((c) => c.n)).toEqual([7])
  })

  it('lists them for that developer only', async () => {
    const mine = await browse(ctx, 'app_wallets', { filters: { developer: 'CADEVOWNER1' } })
    expect(mine.items.map((r) => r.address).sort()).toEqual(['CADEVONE', 'CADEVTWO'])
    expect(mine.items[0]).toMatchObject({ app: 'Alpha pay' })
    expect((await browse(ctx, 'app_wallets', { filters: { developer: 'CADEVOWNER2' } })).total).toBe(0)
  })

  it('finds older wallets by their first passkey, unless two apps share the name', async () => {
    await wallet('CADEVOLD', null)
    await label('CADEVOLD', 'Klyro (Beta pay)')
    await wallet('CADEVPLAIN', null)
    await label('CADEVPLAIN', 'My phone')
    await wallet('CADEVTIE', null)
    await label('CADEVTIE', 'Klyro (Twin)')
    const sql = readFileSync(new URL('../../migrations/100_wallet_app.sql', import.meta.url), 'utf8')
    await ctx.db.query(sql.slice(sql.indexOf('update stellar_accounts')))
    const { rows } = await ctx.db.query('select address, app_id from stellar_accounts where address = any($1) order by address', [WALLETS])
    expect(Object.fromEntries(rows.map((r) => [r.address, r.app_id]))).toEqual({ CADEVONE: 'adev_a', CADEVTWO: 'adev_a', CADEVOLD: 'adev_b', CADEVPLAIN: null, CADEVTIE: null })
  })
})
