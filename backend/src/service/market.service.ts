import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { unavailable } from '../exception/errors'
import { CHAIN_IDS, cached, shown, chainBalances, evmEverywhere, gecko, ping, usdPrice, type ChainId } from '../gateway/market'
import { solanaPoolHistory, solanaPortfolio } from '../gateway/solana-portfolio'
import { sellCheck } from '../gateway/solana-sell-check'
import { FEATURES, activity } from '../gateway/coingecko-log'

export const pricesQuery = z.object({ ids: z.string().regex(/^[a-z0-9,-]{1,400}$/) })
export const historyQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) })
export const searchQuery = z.object({ q: z.string().min(1).max(40) })
const mint = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'That is not a Solana address.')
export const solanaQuery = z.object({ address: mint })
export const solanaHistoryQuery = z.object({ pool: mint, mint })
export const sellQuery = z.object({ mint, amount: z.coerce.number().positive().finite() })
export const balancesQuery = z.object({ chain: z.enum([...(CHAIN_IDS as [ChainId, ...ChainId[]]), 'evm']), address: z.string().min(10).max(80) })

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
    const v = await shown(ctx, 'mkt:ngn', 120, 900, async () => {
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
    await ctx.db
      .query('insert into ngn_rates (day, rate, source) values (current_date, $1, $2) on conflict (day) do update set rate = excluded.rate, source = excluded.source, updated_at = now()', [v.rate, v.source])
      .catch(() => {})
    return v
  }

  /**
   * Daily price of a dollar (USDC) in naira, for the rate chart. One year is fetched from the
   * market price service at most every six hours and sliced for shorter ranges; the last good
   * copy is kept, and Klyro's own daily record of the rate fills in when the service refuses.
   */
  async ngnHistory(q: z.infer<typeof historyQuery>) {
    const ctx = this.ctx
    const since = Date.now() - q.days * 86_400_000
    const slice = (prices: [number, number][]) => ({ prices: prices.filter(([t, v]) => t >= since - 86_400_000 && v > 100) })
    try {
      const year = await shown(ctx, 'mkt:ngnh:365', 6 * 3600, 24 * 3600, async () => {
        const j = await gecko<{ prices: [number, number][] }>(ctx, '/coins/usd-coin/market_chart?vs_currency=ngn&days=365&interval=daily')
        await ctx.redis.set('mkt:ngnh:last', JSON.stringify(j.prices)).catch(() => {})
        return j.prices
      })
      return slice(year)
    } catch (e) {
      const last = await ctx.redis.get('mkt:ngnh:last').catch(() => null)
      if (last) return slice(JSON.parse(last) as [number, number][])
      const { rows } = await ctx.db.query<{ day: Date; rate: string }>('select day, rate from ngn_rates where day >= current_date - $1::int order by day', [q.days])
      if (rows.length >= 2) return { prices: rows.map((r) => [new Date(r.day).getTime(), Number(r.rate)] as [number, number]) }
      throw e
    }
  }

  /** Spot prices in USD and 24h change. */
  async prices(q: z.infer<typeof pricesQuery>) {
    const ctx = this.ctx
    const ids = [...new Set(q.ids.split(','))].slice(0, 30).sort().join(',')
    try {
      return await shown(ctx, `mkt:p:${ids}`, 60, 600, () => gecko<Record<string, { usd: number; usd_24h_change?: number }>>(ctx, `/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`))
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
    const v = await shown(ctx, `mkt:h:${coin}:${q.days}`, 900, 6 * 3600, async () => {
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
    // Short, because the app shows deposits from it; each network's own read is kept longer where nothing arrives (gateway/chains.ts).
    if (q.chain === 'evm') {
      const v = await cached(ctx, `mkt:b:evm:${q.address.toLowerCase()}`, 3, () => evmEverywhere(ctx, q.address))
      return { chain: q.chain, address: q.address, ...v }
    }
    const holdings = await cached(ctx, `mkt:b:${q.chain}:${q.address}`, q.chain === 'solana' ? 8 : 30, () => chainBalances(ctx, q.chain as ChainId, q.address))
    return { chain: q.chain, address: q.address, holdings, unavailable: [] as string[] }
  }

  /** A Solana address's tokens, priced by CoinGecko. Read-only. */
  solana(q: z.infer<typeof solanaQuery>) {
    return solanaPortfolio(this.ctx, q.address)
  }

  solanaHistory(q: z.infer<typeof solanaHistoryQuery>) {
    return solanaPoolHistory(this.ctx, q.pool, q.mint)
  }

  /**
   * A few well-known long-tail Solana tokens, read from CoinGecko now: what a $1,000 sale would fetch and what its checks say.
   * Shown on the CoinGecko page as live proof, not a recommendation. Cached for five minutes.
   */
  sample() {
    const ctx = this.ctx
    const TOKENS = [
      { symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
      { symbol: 'WIF', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
      { symbol: 'POPCAT', mint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr' },
      { symbol: 'FARTCOIN', mint: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump' },
      { symbol: 'JUP', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
    ]
    return cached(ctx, 'mkt:cgsample', 300, async () => {
      const tokens = await Promise.all(
        TOKENS.map(async (t) => {
          try {
            const one = await sellCheck(ctx, t.mint, 1)
            const price = one.paperUsd
            const sale = price > 0 ? await sellCheck(ctx, t.mint, 1000 / price) : one
            return { symbol: t.symbol, priceUsd: price, liquidityUsd: sale.liquidityUsd, volume24hUsd: sale.volume24hUsd, holders: sale.holders, top10Pct: sale.top10Pct, ageDays: sale.ageDays, estimateUsd: sale.estimateUsd, verdict: sale.verdict, checked: sale.checked }
          } catch {
            return null
          }
        }),
      )
      return { at: new Date().toISOString(), saleUsd: 1000, tokens: tokens.filter((x): x is NonNullable<typeof x> => !!x) }
    })
  }

  /** What Klyro uses CoinGecko for, and a live record of the calls it makes (no addresses or search words). */
  async coingecko() {
    return { tier: this.ctx.cfg.COINGECKO_API_KEY ? ('pro' as const) : ('public' as const), features: FEATURES, ...(await activity(this.ctx)) }
  }

  /** What selling a Solana token would likely fetch, and its warning signs. */
  solanaSellCheck(q: z.infer<typeof sellQuery>) {
    return sellCheck(this.ctx, q.mint, q.amount)
  }

  /** RPC health of every chain the app reads. */
  async health() {
    const ctx = this.ctx
    const v = await shown(ctx, 'mkt:health', 30, 300, () => Promise.all(CHAIN_IDS.map((x) => ping(ctx, x))))
    return { chains: v }
  }
}
