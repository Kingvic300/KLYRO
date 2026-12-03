/**
 * SOL price from Jupiter's price API, cached 60 s so every client sees the same number.
 * When Jupiter fails, the last good price (kept 24 h) is returned and marked stale. A price
 * is never invented. It is for display and early limit hints only, never an on-chain rule.
 */
import type { Ctx } from '../configuration/context'
import { ApiError } from '../exception/errors'

const SOL_MINT = 'So11111111111111111111111111111111111111112'
export const PRICE_TTL = 60

export interface PriceResult {
  base: 'SOL'
  price: number
  currency: 'USD'
  source: 'jupiter-price-v3'
  retrievedAt: string
  ageSeconds: number
  fresh: boolean
  stale: boolean
}

const view = (p: { price: number; at: string }, stale: boolean): PriceResult => {
  const age = Math.max(0, Math.round((Date.now() - Date.parse(p.at)) / 1000))
  return { base: 'SOL', price: p.price, currency: 'USD', source: 'jupiter-price-v3', retrievedAt: p.at, ageSeconds: age, fresh: !stale && age <= PRICE_TTL, stale }
}

export async function solPrice(ctx: Ctx): Promise<PriceResult> {
  try {
    const hit = await ctx.redis.get('price:sol')
    if (hit) return view(JSON.parse(hit), false)
  } catch {
    /* cache outage: go to the provider */
  }
  try {
    const res = await ctx.fetch(`${ctx.cfg.JUPITER_PRICE_URL}?ids=${SOL_MINT}`, { signal: AbortSignal.timeout(8_000) })
    if (res.status === 429) throw new ApiError(429, 'rate_limited', 'Jupiter is rate-limiting us.', { retryAfterSeconds: 10 })
    if (!res.ok) throw new ApiError(502, 'provider_error', `Jupiter returned ${res.status}.`)
    const body = (await res.json()) as Record<string, { usdPrice?: unknown } | undefined>
    const price = Number(body?.[SOL_MINT]?.usdPrice)
    if (!Number.isFinite(price) || price <= 0) throw new ApiError(502, 'provider_error', 'Jupiter returned no usable SOL price.')
    const rec = { price, at: new Date().toISOString() }
    try {
      await ctx.redis.multi().set('price:sol', JSON.stringify(rec), 'EX', PRICE_TTL).set('price:sol:last', JSON.stringify(rec), 'EX', 86_400).exec()
    } catch {
      /* ignore */
    }
    return view(rec, false)
  } catch (e) {
    try {
      const last = await ctx.redis.get('price:sol:last')
      if (last) return view(JSON.parse(last), true)
    } catch {
      /* fall through */
    }
    if (e instanceof ApiError) throw e
    const timeout = (e as Error).name === 'TimeoutError'
    throw new ApiError(timeout ? 504 : 502, timeout ? 'provider_timeout' : 'provider_unreachable', 'Could not reach Jupiter for the SOL price.')
  }
}
