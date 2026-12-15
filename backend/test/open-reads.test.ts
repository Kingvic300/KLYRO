import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { bridgeMinimums, MINIMUM_TTL_MS } from '../src/service/treasury/plan'
import { closeCtx, testCtx } from './helpers'

let ctx: Ctx
let app: ReturnType<typeof createApp>
beforeAll(async () => {
  ctx = await testCtx()
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

const from = (path: string) => app.request(path, { headers: { origin: 'https://elsewhere.example' } })

describe('origins', () => {
  it('may read the public price from anywhere, and nothing else', async () => {
    const price = await from('/v1/price/sol')
    expect(price.status).not.toBe(403)
    expect(price.headers.get('access-control-allow-origin')).toBe('*')
    expect((await from('/v1/protocol')).status).toBe(403)
  })
})

describe('bridge minimums', () => {
  it('hold back a refused size until it is big enough or the answer is old', () => {
    const m = bridgeMinimums()
    m.learn('a>b:usdc', 'The bridge refused this: Amount is too low for bridge, try at least 150000', 0)
    expect(m.tooSmall('a>b:usdc', 149999n, 1)).toBe(true)
    expect(m.tooSmall('a>b:usdc', 150000n, 1)).toBe(false)
    expect(m.tooSmall('b>a:usdc', 1n, 1)).toBe(false)
    expect(m.tooSmall('a>b:usdc', 1n, MINIMUM_TTL_MS)).toBe(false)
  })
})
