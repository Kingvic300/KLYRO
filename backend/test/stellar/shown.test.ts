/** Values that are only shown (rates, prices): answered at once from the last good copy and refreshed behind the answer. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { shown } from '../../src/gateway/market'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

describe('shown values', () => {
  let ctx: Ctx
  const KEY = 'test:shown'
  const age = (ms: number, v: unknown) => ctx.redis.set(`shown:${KEY}`, JSON.stringify({ at: Date.now() - ms, v }), 'EX', 60)
  beforeAll(async () => {
    ctx = await testCtx()
    await ctx.redis.del(`shown:${KEY}`)
  })
  afterAll(async () => {
    await ctx.redis.del(`shown:${KEY}`)
    await closeCtx(ctx)
  })

  it('makes one upstream call for many asks at once', async () => {
    let calls = 0
    const ask = () => shown(ctx, KEY, 10, 60, async () => (calls++, await new Promise((r) => setTimeout(r, 50)), 1))
    expect(await Promise.all([ask(), ask(), ask()])).toEqual([1, 1, 1])
    expect(await ask()).toBe(1)
    expect(calls).toBe(1)
  })

  it('answers with the old copy without waiting, then has the new one', async () => {
    await age(20_000, 'old')
    let done = () => {}
    const slow = new Promise<string>((r) => (done = () => r('new')))
    expect(await shown(ctx, KEY, 10, 60, () => slow)).toBe('old')
    done()
    await expect.poll(() => shown(ctx, KEY, 10, 60, async () => 'newer')).toBe('new')
  })

  it('keeps the old copy when the refresh fails, and fails only with nothing to show', async () => {
    const down = async () => Promise.reject(new Error('down'))
    await age(20_000, 'old')
    expect(await shown(ctx, KEY, 10, 60, down)).toBe('old')
    await ctx.redis.del(`shown:${KEY}`)
    await expect(shown(ctx, KEY, 10, 60, down)).rejects.toThrow('down')
  })
})
