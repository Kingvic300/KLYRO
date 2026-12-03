import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { unavailable } from '../exception/errors'
import { cached, chainBalances, gecko, ping, usdPrice, type ChainId } from '../gateway/market'

export const pricesQuery = z.object({ ids: z.string().regex(/^[a-z0-9,-]{1,400}$/) })
export const historyQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) })
export const searchQuery = z.object({ q: z.string().min(1).max(40) })
export const balancesQuery = z.object({ chain: z.enum(['stellar', 'solana', 'ethereum', 'base', 'starknet', 'sui']), address: z.string().min(10).max(80) })

/** Prices, naira rate, token search and watch-only balances. Public, cached in Redis. */
@Injectable()
export class MarketService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /**
   * Naira per US dollar (USDC), for showing balances in naira: Linq's cash-out rate when Linq is on
   * (what the user would actually get), otherwise the market price of USDC in naira.
   */
  async ngn() {
    const ctx = this.ctx
    const v = await cached(ctx, 'mkt:ngn', 120, async () => {
      if (ctx.cfg.LINQ_ENABLED) {
        const { linq } = await import('./stellar/cashout')
        const l = await linq<{ rate?: number }>(ctx, '/b2b/rate', { auth: false }).catch(() => null)
        if (typeof l?.rate === 'number' && l.rate > 100 && l.rate < 100_000) return { rate: l.rate, source: 'linq' as const }
      }
      const g = await gecko<{ 'usd-coin'?: { ngn?: number } }>(ctx, '/simple/price?ids=usd-coin&vs_currencies=ngn')
      const rate = g['usd-coin']?.ngn
      if (typeof rate !== 'number' || rate < 100) throw unavailable('The naira rate is not available right now.', 'rate_unavailable')
      return { rate, source: 'market' as const }
    })
    return v
  }

  /** Daily market price of a dollar (USDC) in naira, for the rate chart. */
  async ngnHistory(q: z.infer<typeof historyQuery>) {
    const ctx = this.ctx
    return cached(ctx, `mkt:ngnh:${q.days}`, 900, async () => {
      const j = await gecko<{ prices: [number, number][] }>(ctx, `/coins/usd-coin/market_chart?vs_currency=ngn&days=${q.days}&interval=daily`)
      return { prices: j.prices.filter(([, v]) => v > 100) }
    })
  }

  /** Spot prices in USD and 24h change. */
  async prices(q: z.infer<typeof pricesQuery>) {
    const ctx = this.ctx
    const ids = [...new Set(q.ids.split(','))].slice(0, 30).sort().join(',')
    try {
      return await cached(ctx, `mkt:p:${ids}`, 60, () => gecko<Record<string, { usd: number; usd_24h_change?: number }>>(ctx, `/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`))
    } catch (e) {
      // The free price API rate-limits; never leave a balance unpriced when a fallback exists.
      const out: Record<string, { usd: number }> = {}
      for (const coin of ids.split(',')) {
        const p = await usdPrice(ctx, coin)
        if (p !== null) out[coin] = { usd: p }
      }
      if (!Object.keys(out).length) throw e
      return out
    }
  }

  /** Daily USD prices for net-worth history, P&L and watchlist charts. */
  async history(coin: string, q: z.infer<typeof historyQuery>) {
    const ctx = this.ctx
    const v = await cached(ctx, `mkt:h:${coin}:${q.days}`, 900, async () => {
      const j = await gecko<{ prices: [number, number][] }>(ctx, `/coins/${coin}/market_chart?vs_currency=usd&days=${q.days}&interval=daily`)
      return { id: coin, prices: j.prices }
    })
    return v
  }

  /** Token discovery: search coins, with the chains each one is on. */
  async search(q: z.infer<typeof searchQuery>) {
    const ctx = this.ctx
    const v = await cached(ctx, `mkt:s:${q.q.toLowerCase()}`, 3600, async () => {
      const j = await gecko<{ coins: { id: string; name: string; symbol: string; market_cap_rank: number | null; thumb: string }[] }>(ctx, `/search?query=${encodeURIComponent(q.q)}`)
      return { coins: j.coins.slice(0, 15).map((x) => ({ id: x.id, name: x.name, symbol: x.symbol, rank: x.market_cap_rank, thumb: x.thumb, verified: x.market_cap_rank !== null && x.market_cap_rank <= 500 })) }
    })
    return v
  }

  /** Watch-only balances of an address on another chain. */
  async balances(q: z.infer<typeof balancesQuery>) {
    const ctx = this.ctx
    const holdings = await cached(ctx, `mkt:b:${q.chain}:${q.address}`, 30, () => chainBalances(ctx, q.chain, q.address))
    return { chain: q.chain, address: q.address, holdings }
  }

  /** RPC health of every chain the app reads. */
  async health() {
    const ctx = this.ctx
    const v = await cached(ctx, 'mkt:health', 30, () => Promise.all((['stellar', 'solana', 'ethereum', 'base', 'starknet', 'sui'] as ChainId[]).map((x) => ping(ctx, x))))
    return { chains: v }
  }
}
