/** Buying and selling GNOT with Klyro: each order pays out once, or the money goes back. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const DESK = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5'
const MINE = 'g1hk93xdyud39t7st2j2rg4a8usgusn0927n68z8'
const OTHER = 'g16h3lzcea2tcvfvd3d409cvr50ntvn9tk4jrv0r'
const usdc = vi.hoisted(() => ({ list: [] as { to: string; units: bigint }[], error: null as Error | null }))
/** A Gno chain in memory: balances by nobody, one sequence, and what each hash did. */
const gno = vi.hoisted(() => ({ stock: 0n, seq: 0n, txs: new Map<string, any>(), signed: new Map<string, any>(), broadcasts: 0, down: false, refuse: false }))
vi.mock('../../src/service/stellar/net', async (orig) => {
  const { Keypair } = await import('@stellar/stellar-sdk')
  const paymaster = Keypair.random()
  return { ...(await orig<object>()), stellarNet: () => ({ name: 'mainnet', xlmSac: 'CXLM', usdcSac: 'CUSDC', paymaster }) }
})
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  read: async () => 10_000_0000000n,
  paymasterTransfer: async (_n: unknown, _sac: string, to: string, units: bigint, signed?: (h: string, t: number) => Promise<void>) => {
    await signed?.(`s${usdc.list.length}`, 1)
    if (usdc.error) throw usdc.error
    usdc.list.push({ to, units })
    return { hash: `usdc${usdc.list.length}` }
  },
}))
vi.mock('../../src/gateway/gno-transfer', () => ({
  SEND_FEE: 5_000n,
  addressOf: async () => DESK,
  ugnotOf: async () => gno.stock,
  sequenceOf: async () => gno.seq,
  readTransfer: async (_c: unknown, hash: string) => gno.txs.get(hash) ?? 'unknown',
  signTransfer: async (_c: unknown, _k: string, to: string, ugnot: bigint, memo: string) => {
    const hash = `g${gno.signed.size}`
    gno.signed.set(hash, { from: DESK, to, ugnot, memo, at: new Date(), sequence: gno.seq })
    return { raw: hash, hash, sequence: gno.seq }
  },
  broadcast: async (_c: unknown, raw: string) => {
    gno.broadcasts++
    const t = gno.signed.get(raw)
    if (gno.down || t.sequence !== gno.seq) return 'refused'
    gno.seq++
    if (gno.refuse) return void gno.txs.set(raw, 'refused')
    gno.stock -= t.ugnot + 5_000n
    gno.txs.set(raw, t)
    return null
  },
}))

const { fulfilGnoBuy, gnoDeskTick, GnoDeskService, ugnotFor, usdcFor, usdcNotPaid } = await import('../../src/service/gno-desk.service')
const price = { usd: 0.04, age: 0 }
const fakeFetch = (async () => new Response(JSON.stringify({ 'gno-land': { usd: price.usd, last_updated_at: Math.floor(Date.now() / 1000) - price.age } }))) as unknown as typeof fetch

describe('the GNOT desk', () => {
  let ctx: Ctx, desk: InstanceType<typeof GnoDeskService>, me: string
  beforeAll(async () => {
    ctx = await testCtx({ GNO_DESK_KEY: '1'.repeat(64), GNO_DESK_BUDGET_USDC: '60' }, { fetch: fakeFetch })
    desk = new GnoDeskService(ctx)
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(gno, { stock: 5_000_000_000n, seq: 0n, txs: new Map(), signed: new Map(), broadcasts: 0, down: false, refuse: false })
    Object.assign(usdc, { list: [], error: null })
    Object.assign(price, { usd: 0.04, age: 0 })
    await ctx.db.query('delete from gno_desk_orders')
    await ctx.db.query(`delete from payouts where key like 'gno-desk:%'`)
    await ctx.redis.del('gno:desk:price')
    me = Keypair.random().publicKey()
  })
  const buy = (amount = '10') => desk.order(me, { side: 'buy', amount, gnoAddress: MINE })
  const sell = (amount = '100') => desk.order(me, { side: 'sell', amount, gnoAddress: MINE })
  const only = async () => (await desk.list(me)).items[0]
  const late = (id: string) => ctx.db.query(`update gno_desk_orders set expires_at = now() - interval '1 hour' where id = $1`, [id])
  const deposit = (id: string, over: object = {}) => {
    gno.txs.set('dep', { from: MINE, to: DESK, ugnot: 100_000_000n, memo: id, at: new Date(), ...over })
    return desk.deposited(me, id, 'dep')
  }

  it('rounds in Klyro’s favour', () => {
    expect(ugnotFor(100_000_000n, 0.04, 200)).toBe(245_098_039n) // 10 / (0.04 × 1.02)
    expect(usdcFor(100_000_000n, 0.04, 200)).toBe(39_200_000n) // 100 × 0.04 × 0.98
  })
  it('sends GNOT once for a paid order', async () => {
    const o = await buy()
    expect(o.action).toMatchObject({ type: 'transfer', asset: 'USDC', amount: '10' })
    expect(await fulfilGnoBuy(ctx, o.requestId!, me)).toMatchObject({ status: 'paid' })
    expect(await fulfilGnoBuy(ctx, o.requestId!, me)).toBeNull()
    await gnoDeskTick(ctx)
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'done', gnot: '245.098039' })
    expect([...gno.txs.values()]).toMatchObject([{ to: MINE, ugnot: 245_098_039n, memo: o.order.id }])
    expect(usdc.list).toEqual([])
  })
  it('sends the same bytes again after a lost answer, never a second payment', async () => {
    const o = await buy()
    await fulfilGnoBuy(ctx, o.requestId!, me)
    gno.down = true
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'sending' })
    gno.down = false
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'done' })
    expect(gno.signed.size).toBe(1)
    expect(gno.broadcasts).toBe(2)
  }, 40_000)
  it('waits for a node that has not seen its last send', async () => {
    const a = await buy()
    await fulfilGnoBuy(ctx, a.requestId!, me)
    await gnoDeskTick(ctx)
    const b = await buy()
    await fulfilGnoBuy(ctx, b.requestId!, me)
    gno.seq = 0n
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'paid' })
    gno.seq = 1n
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'done' })
  })
  it('pays back a late payment, one paid after cancelling, one Gno refused, and one it has no GNOT for', async () => {
    const run = async (before: (id: string) => Promise<unknown> | void, after?: () => void) => {
      const o = await buy()
      await before(o.order.id)
      await fulfilGnoBuy(ctx, o.requestId!, me)
      after?.()
      await gnoDeskTick(ctx)
      await gnoDeskTick(ctx)
      expect(await only()).toMatchObject({ status: 'refunded' })
    }
    await run(late)
    await run((id) => desk.cancel(me, id))
    await run(() => void (gno.refuse = true))
    gno.refuse = false
    await run(() => {}, () => (gno.stock = 1n))
    expect(usdc.list).toEqual(Array(4).fill({ to: me, units: 100_000_000n }))
    expect([...gno.txs.values()]).toEqual(['refused'])
  }, 40_000)
  it('pays USDC once for GNOT it received', async () => {
    const o = await sell()
    expect(o.deposit).toEqual({ address: DESK, ugnot: '100000000', memo: o.order.id })
    await deposit(o.order.id)
    await gnoDeskTick(ctx)
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'done', usdc: '3.92' })
    expect(usdc.list).toEqual([{ to: me, units: 39_200_000n }])
  })
  it('does not pay twice when the USDC answer is lost', async () => {
    const o = await sell()
    await deposit(o.order.id)
    usdc.error = new Error('timeout')
    await gnoDeskTick(ctx)
    usdc.error = null
    await gnoDeskTick(ctx)
    expect(usdc.list).toEqual([])
    expect(await only()).toMatchObject({ status: 'received', stellarTx: null })
    // healTick, once Stellar shows it never happened.
    await usdcNotPaid(ctx, o.order.id)
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'done' })
    expect(usdc.list).toHaveLength(1)
  })
  it('pays nothing for a transfer that is not this order’s', async () => {
    for (const over of [{ memo: 'gdk_someone' }, { from: OTHER }, { to: OTHER }]) {
      const o = await sell()
      await deposit(o.order.id, over)
      await gnoDeskTick(ctx)
      expect(await only()).toMatchObject({ status: 'failed' })
    }
    expect(usdc.list).toEqual([])
  })
  it('still honours a deposit that shows up after its order closed', async () => {
    const o = await sell()
    await desk.deposited(me, o.order.id, 'dep')
    await ctx.db.query(`update gno_desk_orders set signed_at = now() - interval '11 minutes' where id = $1`, [o.order.id])
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'expired' })
    gno.txs.set('dep', { from: MINE, to: DESK, ugnot: 100_000_000n, memo: o.order.id, at: new Date(Date.now() + 3_600_000) })
    await ctx.db.query(`update gno_desk_orders set updated_at = now() - interval '11 minutes' where id = $1`, [o.order.id])
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'returned' })
    expect(usdc.list).toEqual([])
  })
  it('returns GNOT that came late or in another amount', async () => {
    const a = await sell()
    await late(a.order.id)
    await deposit(a.order.id)
    await gnoDeskTick(ctx)
    expect(await only()).toMatchObject({ status: 'returned' })
    const b = await sell()
    await deposit(b.order.id, { ugnot: 7_000_000n })
    await gnoDeskTick(ctx)
    expect([...gno.txs.values()].filter((t) => t.from === DESK)).toMatchObject([{ to: MINE, ugnot: 100_000_000n }, { to: MINE, ugnot: 7_000_000n }])
    expect(usdc.list).toEqual([])
  })
  it('never promises more than it holds', async () => {
    gno.stock = 300_000_000n
    await buy()
    me = Keypair.random().publicKey()
    await expect(buy()).rejects.toMatchObject({ code: 'desk_empty' })
    await sell('1250') // 49 of the 60 USDC budget
    me = Keypair.random().publicKey()
    await expect(sell('500')).rejects.toMatchObject({ code: 'desk_empty' })
  })
  it('refuses old prices, odd sizes, its own address and a second open order', async () => {
    price.age = 3600
    await expect(buy()).rejects.toMatchObject({ code: 'price_unavailable' })
    price.age = 0
    await expect(buy('0.5')).rejects.toMatchObject({ code: 'amount_too_small' })
    await expect(buy('51')).rejects.toMatchObject({ code: 'amount_too_large' })
    await expect(desk.order(me, { side: 'buy', amount: '5', gnoAddress: DESK })).rejects.toMatchObject({ status: 400 })
    await buy()
    await expect(buy()).rejects.toMatchObject({ code: 'order_open' })
  })
  it('is off without its key, or when it shares the gas station’s', async () => {
    const off = (cfg: object) => new GnoDeskService({ ...ctx, cfg: { ...ctx.cfg, ...cfg } } as Ctx).config()
    expect(await off({ GNO_DESK_KEY: undefined })).toEqual({ enabled: false })
    expect(await off({ GNO_SPONSOR_KEY: '1'.repeat(64) })).toEqual({ enabled: false })
  })
})
