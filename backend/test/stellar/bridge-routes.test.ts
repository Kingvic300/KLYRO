/** Coins the bridge has no route for are not offered; a minimum it asks for is shown before anyone sends. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

vi.mock('../../src/service/stellar/net', async (orig) => {
  const { Keypair } = await import('@stellar/stellar-sdk')
  const paymaster = Keypair.random()
  return { ...(await orig<object>()), stellarNet: () => ({ name: 'testnet', paymaster }) }
})
const { quoteIn, routesTick, sources } = await import('../../src/service/stellar/bridge-in')
const { bridgeRoutes } = await import('../../src/service/stellar/bridge-routes')
const { settleNetworks } = await import('../../src/service/connect/naira-settle')
const { BridgeService } = await import('../../src/service/bridge.service')

const TOKENS = [
  { assetId: 'ton-usdt', blockchain: 'ton', symbol: 'USDT', decimals: 6, price: 1 },
  { assetId: 'tron-trx', blockchain: 'tron', symbol: 'TRX', decimals: 6, price: 0.25 },
  { assetId: 'tron-usdt', blockchain: 'tron', symbol: 'USDT', decimals: 6, price: 1 },
  { assetId: 'eth-usdt', blockchain: 'eth', symbol: 'USDT', decimals: 6, price: 1 },
  { assetId: 'stellar-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7, price: 1 },
]
const NONE = 'Quoting for this pair is not available'
const world = { ton: NONE as string | null, status: 400, asked: [] as any[] }
const fetch = (async (url: string, init?: RequestInit) => {
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
  if (String(url).endsWith('/v0/tokens')) return json(TOKENS)
  const q = JSON.parse(String(init!.body))
  world.asked.push(q)
  if ([q.originAsset, q.destinationAsset].includes('ton-usdt') && world.ton) return json({ message: world.ton }, world.status)
  const usd = Number(q.amount) / 1e6 * (TOKENS.find((t) => t.assetId === q.originAsset)?.price ?? 1)
  if (q.originAsset.startsWith('tron-') && usd < 100) return json({ message: 'Temporary swap limits: minimum swap amount is $100' }, 400)
  return json({ quote: { amountIn: q.amount, amountOut: '1000000000', minAmountOut: '990000000', depositAddress: q.dry ? undefined : 'TDeposit' } })
}) as typeof globalThis.fetch

describe('which coins the bridge takes', () => {
  let ctx: Ctx
  const ME = Keypair.random().publicKey()
  const refund = 'TNXoiAJ3dct8Fjg4M9fkLFh9S2v9TXc32G'
  const names = async () => (await sources(ctx)).map((s) => s.assetId).sort()
  beforeAll(async () => {
    ctx = await testCtx({ STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test' }, { fetch })
  })
  afterAll(async () => {
    await ctx?.redis.del('bridge:routes')
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(world, { ton: NONE, status: 400, asked: [] })
    await ctx.redis.del('bridge:routes')
  })

  it('offers everything until it has checked, and opens nothing by checking', async () => {
    expect(await names()).toEqual(['eth-usdt', 'ton-usdt', 'tron-trx', 'tron-usdt'])
    await routesTick(ctx)
    expect(world.asked.length).toBeGreaterThan(6)
    expect(world.asked.every((q) => q.dry === true)).toBe(true)
  })

  it('leaves out a coin with no route, both ways, and brings it back', async () => {
    await routesTick(ctx)
    expect(await names()).toEqual(['eth-usdt', 'tron-trx', 'tron-usdt'])
    const out = async () => (await new BridgeService(ctx).getBridgeOptions()).destinations.map((d) => d.assetId)
    expect(await out()).toEqual(['eth-usdt', 'tron-usdt'])
    expect((await settleNetworks(ctx)).map((n) => n.chain)).toEqual(['stellar', 'eth', 'tron'])
    world.ton = null
    await routesTick(ctx)
    expect(await names()).toContain('ton-usdt')
    expect(await out()).toContain('ton-usdt')
  })

  it('does not hide a coin over an error that says nothing about the route', async () => {
    Object.assign(world, { ton: 'Internal server error', status: 500 })
    await routesTick(ctx)
    expect(await names()).toContain('ton-usdt')
  })

  it('says the minimum with the coin', async () => {
    await routesTick(ctx)
    const s = await sources(ctx)
    expect(s.find((x) => x.assetId === 'tron-trx')?.minUsd).toBe(100)
    expect(s.find((x) => x.assetId === 'eth-usdt')?.minUsd).toBeUndefined()
    expect((await bridgeRoutes(ctx)).out).toEqual({ 'ton-usdt': { off: true } })
  })

  it('refuses less than the minimum in plain words, and an open amount starts at it, checked or not', async () => {
    await expect(quoteIn(ctx, ME, { sourceAsset: 'tron-trx', amount: '80', refundTo: refund })).rejects.toThrow('TRX on Tron has a $100 minimum right now. Send at least 408 TRX.')
    const open = () => quoteIn(ctx, ME, { sourceAsset: 'tron-trx', refundTo: refund })
    expect((await open()).order).toMatchObject({ flexible: true, amount: '408' })
    await routesTick(ctx)
    world.asked = []
    expect((await open()).order.amount).toBe('408')
    expect(world.asked).toHaveLength(1)
  })
})
