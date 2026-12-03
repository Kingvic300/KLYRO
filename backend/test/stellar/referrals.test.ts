/** Invite links: who invited a new wallet, and the list each wallet sees. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createApp } from '../../src/app'
import { StellarService } from '../../src/service/stellar.service'
import { ORIGIN, closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const G = (c: string) => 'G' + c.repeat(55)
const A = G('A'), B = G('B'), C = G('C'), D = G('D')

describe('referrals', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  let svc: StellarService
  beforeAll(async () => {
    ctx = await testCtx({ STELLAR_NETWORK: 'testnet', STELLAR_FACTORY_ID: 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE', STELLAR_PAYMASTER_SECRET: 'SBUCMGOAUZ2VHPDHLFHUJKKN57G6YDOMFL3Y3T7CZZRLUOFKWA2IL2NO', STELLAR_RPC_URL: 'http://127.0.0.1:9' })
    app = createApp(ctx)
    svc = (await app.init()).get(StellarService)
    await ctx.db.query('delete from stellar_usernames where address = any($1)', [[A, B, C, D]])
    await ctx.db.query('delete from stellar_accounts where address = any($1)', [[A, B, C, D]])
    for (const a of [A, B, C, D]) await ctx.db.query("insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', '\\x00', 'c')", [a])
    await ctx.db.query("insert into stellar_usernames (name, address) values ('inviter_a', $1), ('friend_b', $2)", [A, B])
    await ctx.redis.set('st:tok:' + createHash('sha256').update('reftoken').digest('hex'), A, 'EX', 600)
  })
  afterAll(async () => {
    await app.close()
    await closeCtx(ctx)
  })

  it('records the inviter from an @username or an address, once, and never the wallet itself', async () => {
    const record = (svc as unknown as { recordReferral: (a: string, r: string) => Promise<void> }).recordReferral.bind(svc)
    await record(B, '@Inviter_A')
    await record(B, D) // already set: kept
    await record(C, A.toLowerCase())
    await record(D, D) // itself: ignored
    await record(D, '@nobody_here') // unknown: ignored
    const { rows } = await ctx.db.query('select address, referred_by from stellar_accounts where address = any($1) order by address', [[B, C, D]])
    expect(rows).toEqual([{ address: B, referred_by: A }, { address: C, referred_by: A }, { address: D, referred_by: null }])
  })

  it('lists the people a wallet invited, only to that wallet', async () => {
    const get = (token?: string) => app.request(`/v1/stellar/accounts/${A}/referrals`, { headers: { origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}) } })
    expect((await get()).status).toBe(401)
    const r = await get('reftoken')
    expect(r.status).toBe(200)
    const j = await r.json()
    expect(j.count).toBe(2)
    expect(j.items.map((x: { name: string | null }) => x.name).sort()).toEqual(['friend_b', null].sort())
  })
})
