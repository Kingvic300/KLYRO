/** The free GNOT top-up: once for each wallet and each Gno address, and never twice after a lost answer. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const MINE = 'g1hk93xdyud39t7st2j2rg4a8usgusn0927n68z8'
const OTHER = 'g16h3lzcea2tcvfvd3d409cvr50ntvn9tk4jrv0r'
const gno = vi.hoisted(() => ({ balance: 0n, sent: [] as string[], txs: new Map<string, unknown>(), n: 0, down: false, refuse: false }))
vi.mock('../../src/gateway/gno-transfer', () => ({
  ugnotOf: async () => gno.balance,
  readTransfer: async (_c: unknown, hash: string) => gno.txs.get(hash) ?? 'unknown',
  signTransfer: async (_c: unknown, _k: string, to: string) => ({ raw: to, hash: `h${++gno.n}`, sequence: 0n }),
  broadcast: async (_c: unknown, to: string) => {
    if (gno.down) return 'timeout'
    gno.txs.set(`h${gno.n}`, gno.refuse ? 'refused' : { to })
    if (!gno.refuse) gno.sent.push(to)
    return null
  },
}))
const { GnoGasService } = await import('../../src/service/gno-gas.service')

describe('the free GNOT top-up', () => {
  let ctx: Ctx, gas: InstanceType<typeof GnoGasService>, me: string
  beforeAll(async () => {
    ctx = await testCtx({ GNO_SPONSOR_KEY: '1'.repeat(64), GNO_GAS_DAILY_GRANTS: '2' })
    gas = new GnoGasService(ctx)
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(gno, { balance: 0n, sent: [], txs: new Map(), n: 0, down: false, refuse: false })
    await ctx.db.query('delete from gno_gas_grants')
    await ctx.redis.del('gno:gas:sending', `gno:gas:day:${new Date().toISOString().slice(0, 10)}`)
    me = Keypair.random().publicKey()
  })
  const age = () => ctx.db.query(`update gno_gas_grants set created_at = now() - interval '1 year'`)

  it('is given once, however long ago, to a wallet and to an address', async () => {
    expect(await gas.status(me)).toEqual({ available: true })
    expect(await gas.grant(me, MINE)).toMatchObject({ amount: 100_000 })
    await age()
    expect(await gas.status(me)).toEqual({ available: false })
    await expect(gas.grant(me, OTHER)).rejects.toMatchObject({ code: 'already_granted' })
    await expect(gas.grant(Keypair.random().publicKey(), MINE)).rejects.toMatchObject({ code: 'already_granted' })
    expect(gno.sent).toEqual([MINE])
  })
  it('is sent once when asked for twice together', async () => {
    const r = await Promise.allSettled([gas.grant(me, MINE), gas.grant(me, OTHER)])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(gno.sent).toHaveLength(1)
  })
  it('reads the chain after a lost answer instead of sending again', async () => {
    gno.down = true
    await expect(gas.grant(me, MINE)).rejects.toMatchObject({ code: 'pending' })
    gno.down = false
    await expect(gas.grant(me, MINE)).rejects.toMatchObject({ code: 'pending' })
    gno.txs.set('h1', { to: MINE })
    await age()
    await expect(gas.grant(me, MINE)).rejects.toMatchObject({ code: 'already_granted' })
    expect(gno.sent).toEqual([])
  }, 40_000)
  it('can be asked for again when it never got in or Gno refused it', async () => {
    gno.refuse = true
    await expect(gas.grant(me, MINE)).rejects.toMatchObject({ status: 503 })
    gno.refuse = false
    expect(await gas.status(me)).toEqual({ available: true })
    await ctx.db.query(`insert into gno_gas_grants (wallet, gno_address, ugnot, gno_tx) values ($1, $2, 1, 'lost')`, [me, MINE])
    await age()
    expect(await gas.status(me)).toEqual({ available: true })
    expect(await gas.grant(me, MINE)).toMatchObject({ amount: 100_000 })
  })
  it('keeps to the daily total, and is not for a wallet that has gas', async () => {
    gno.balance = 50_000n
    await expect(gas.grant(me, MINE)).rejects.toMatchObject({ code: 'not_needed' })
    gno.balance = 0n
    await gas.grant(me, MINE)
    await ctx.db.query('delete from gno_gas_grants')
    await gas.grant(me, MINE)
    await ctx.db.query('delete from gno_gas_grants')
    await expect(gas.grant(me, MINE)).rejects.toMatchObject({ code: 'daily_limit' })
  })
})
