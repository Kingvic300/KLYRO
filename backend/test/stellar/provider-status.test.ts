/** The public status: an outage is said after two failed checks, a blip is not, and silence is never "fine". */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const up = vi.hoisted(() => ({ stellar: true, naira: true, swaps: true, circle: true }))
vi.mock('../../src/service/stellar/net', async (o) => ({ ...(await o<object>()), stellarNet: () => ({ name: 'mainnet', rpcUrl: 'http://rpc.test' }) }))
vi.mock('../../src/service/stellar/core', async (o) => ({ ...(await o<object>()), server: () => ({ getLatestLedger: async () => { if (!up.stellar) throw new Error('down') } }) }))
vi.mock('../../src/service/stellar/cashout', async (o) => ({ ...(await o<object>()), cashoutOff: () => null, linq: async () => { if (!up.naira) throw new Error('secret-host refused'); return { rate: 1500 } } }))
const { providerStatus, providerStatusTick } = await import('../../src/service/provider-status')

const fetch = (async (url: string) => {
  const ok = String(url).includes('iris') ? up.circle : up.swaps
  return new Response(JSON.stringify(ok ? [{ assetId: 'ton-usdt', blockchain: 'ton', symbol: 'USDT', decimals: 6 }] : { message: 'x' }), { status: ok ? 200 : 500 })
}) as typeof globalThis.fetch

describe('provider status', () => {
  let ctx: Ctx
  const state = async (id: string) => (await providerStatus(ctx)).services.find((s) => s.id === id)?.state
  beforeAll(async () => {
    ctx = await testCtx({ STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test' }, { fetch })
  })
  afterAll(async () => {
    await ctx?.redis.del('providers:status', 'bridge:routes')
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(up, { stellar: true, naira: true, swaps: true, circle: true })
    await ctx.redis.del('providers:status', 'bridge:routes')
  })

  it('is unknown before the first check and when checks stop', async () => {
    expect((await providerStatus(ctx)).state).toBe('unknown')
    await providerStatusTick(ctx)
    expect((await providerStatus(ctx)).state).toBe('ok')
    const kept = JSON.parse((await ctx.redis.get('providers:status'))!)
    await ctx.redis.set('providers:status', JSON.stringify({ ...kept, at: Date.now() - 6 * 60_000 }))
    expect((await providerStatus(ctx)).state).toBe('unknown')
  })

  it.each(['stellar', 'naira', 'swaps', 'circle'] as const)('says %s is down after two failures, and only it, then back', async (id) => {
    await providerStatusTick(ctx)
    up[id] = false
    await providerStatusTick(ctx)
    expect(await state(id)).toBe('ok')
    await providerStatusTick(ctx)
    const s = await providerStatus(ctx)
    expect(s.state).toBe('down')
    expect(s.services.filter((x) => x.state === 'down').map((x) => x.id)).toEqual([id])
    // What the provider said is for the log, not the public.
    expect(JSON.stringify(s)).not.toContain('secret-host')
    up[id] = true
    await providerStatusTick(ctx)
    expect(await state(id)).toBe('ok')
  })

  it('lists the coins that are off or have a minimum', async () => {
    await ctx.redis.set('bridge:routes', JSON.stringify({ in: { 'ton-usdt': { off: true } }, out: { 'ton-usdt': { off: true } } }))
    expect((await providerStatus(ctx)).coins).toEqual([{ symbol: 'USDT', network: 'TON', receive: false, send: false, minUsd: null }])
  })
})
