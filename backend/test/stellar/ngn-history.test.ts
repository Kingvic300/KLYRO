/** The rate chart keeps working when the market price service refuses (429). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app'
import { ORIGIN, closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

describe('naira rate history', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  let limited = false
  const day = 86_400_000
  beforeAll(async () => {
    const fake = (async (url: string) => {
      if (limited) return new Response('{}', { status: 429 })
      if (String(url).includes('market_chart')) return Response.json({ prices: Array.from({ length: 366 }, (_, i) => [Date.now() - (365 - i) * day, 1400 + i]) })
      return Response.json({ 'usd-coin': { ngn: 1500 } })
    }) as typeof fetch
    ctx = await testCtx({}, { fetch: fake })
    app = createApp(ctx)
    await ctx.redis.del('shown:mkt:ngnh:365', 'mkt:ngnh:last', 'shown:mkt:ngn')
    await ctx.db.query('delete from ngn_rates')
  })
  afterAll(async () => {
    await app.close()
    await closeCtx(ctx)
  })
  const get = (days: number) => app.request(`/v1/market/ngn/history?days=${days}`, { headers: { origin: ORIGIN } })

  it('slices one fetched year for each range', async () => {
    const w = await (await get(7)).json()
    expect(w.prices.length).toBeGreaterThanOrEqual(7)
    expect(w.prices.length).toBeLessThanOrEqual(9)
    expect((await (await get(365)).json()).prices.length).toBe(366)
  })

  it('serves the last good copy when the service refuses', async () => {
    limited = true
    await ctx.redis.del('shown:mkt:ngnh:365')
    const r = await get(30)
    expect(r.status).toBe(200)
    expect((await r.json()).prices.length).toBeGreaterThan(25)
  })

  it('falls back to Klyro’s own daily record of the rate', async () => {
    await ctx.redis.del('shown:mkt:ngnh:365', 'mkt:ngnh:last')
    await ctx.db.query("insert into ngn_rates (day, rate, source) values (current_date - 2, 1490, 'market'), (current_date - 1, 1495, 'market'), (current_date, 1500, 'market')")
    const j = await (await get(30)).json()
    expect(j.prices.map((p: [number, number]) => p[1])).toEqual([1490, 1495, 1500])
  })

  it('records today’s rate whenever the rate is served', async () => {
    limited = false
    await ctx.db.query('delete from ngn_rates')
    await ctx.redis.del('shown:mkt:ngn')
    expect((await app.request('/v1/market/ngn', { headers: { origin: ORIGIN } })).status).toBe(200)
    const { rows } = await ctx.db.query('select rate::float as rate from ngn_rates where day = current_date')
    expect(rows).toEqual([{ rate: 1500 }])
  })
})
