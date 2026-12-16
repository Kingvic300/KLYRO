import { Injectable, Optional } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, notFound, unavailable } from '../exception/errors'
import { chainBalances, evmEverywhere, type ChainId } from '../gateway/market'
import { cacheTick } from '../gateway/coingecko-log'
import { upstreamStats } from './http'
import { addDec, fromScaled, mulDec, pctDec, plain, toScaled } from './money'
import { CoinGeckoProvider } from './providers/coingecko.provider'
import { GeckoTerminalProvider } from './providers/geckoterminal.provider'
import { NETWORKS } from './registry'
import { AssetRepository, type Asset } from './repositories'
import type { AssetDetails, Candle, History, MarketProvider, MarketRow, OnchainProvider, Period, Pool, ProviderNetwork, TokenPrice, TrendingRow } from './types'

/** Every answer says where it came from, when, and whether it is the last good one because the provider failed. */
export interface Answer<T> {
  data: T
  source: string
  at: string
  stale: boolean
}

const TTL = { prices: 25, listings: 180, trending: 180, metadata: 12 * 3600, history: { short: 120, long: 600 }, networks: 24 * 3600, pools: 120, onchain: 30, ohlcv: 300 }
const LAST_TTL = 7 * 86_400

@Injectable()
export class MarketDataService {
  readonly repo: AssetRepository
  readonly cg: MarketProvider
  readonly gt: OnchainProvider
  private registryReady: Promise<void> | null = null

  constructor(@InjectCtx() private readonly ctx: Ctx, @Optional() providers?: { market?: MarketProvider; onchain?: OnchainProvider }) {
    this.repo = new AssetRepository(ctx)
    this.cg = providers?.market ?? new CoinGeckoProvider(ctx)
    this.gt = providers?.onchain ?? new GeckoTerminalProvider(ctx)
  }

  /** The registry is written the first time it is needed, from the token tables the app already has. */
  private ready() {
    return (this.registryReady ??= this.repo.count().then(async (n) => {
      if (n === 0) await this.repo.sync()
    }).catch((e) => {
      this.registryReady = null
      throw e
    }))
  }

  /**
   * Fresh from cache if there; else from the provider, remembering it twice (a short copy, and a week-long "last good" copy).
   * If the provider fails, the last good copy is returned and marked stale. Never a zero, never an invented price.
   */
  private async keep<T>(key: string, ttl: number, source: string, load: () => Promise<T>): Promise<Answer<T>> {
    const r = this.ctx.redis
    const hit = await r.get(`md:${key}`).catch(() => null)
    if (hit) {
      void cacheTick(this.ctx, true)
      return { ...(JSON.parse(hit) as { data: T; at: string }), source, stale: false }
    }
    void cacheTick(this.ctx, false)
    try {
      const data = await load()
      const at = new Date().toISOString()
      const body = JSON.stringify({ data, at })
      await Promise.all([r.set(`md:${key}`, body, 'EX', ttl), r.set(`md:last:${key}`, body, 'EX', LAST_TTL)]).catch(() => {})
      return { data, source, at, stale: false }
    } catch (e) {
      const last = await r.get(`md:last:${key}`).catch(() => null)
      if (last) return { ...(JSON.parse(last) as { data: T; at: string }), source, stale: true }
      throw unavailable(`${source} market data is not available right now.`, 'market_data_unavailable')
    }
  }

  /* ------------------------------------------------------------------ CoinGecko */

  /** Many coins at once, one upstream call for the ones not cached. */
  async prices(coinIds: string[]): Promise<Answer<Record<string, MarketRow>>> {
    const ids = [...new Set(coinIds)].slice(0, 100)
    const out: Record<string, MarketRow> = {}
    let stale = false
    let at = new Date().toISOString()
    const missing: string[] = []
    for (const id of ids) {
      const hit = await this.ctx.redis.get(`md:price:${id}`).catch(() => null)
      if (hit) out[id] = JSON.parse(hit)
      else missing.push(id)
    }
    if (missing.length) {
      try {
        for (const row of await this.cg.getAssetPrices(missing)) {
          out[row.coinId] = row
          const body = JSON.stringify(row)
          await Promise.all([this.ctx.redis.set(`md:price:${row.coinId}`, body, 'EX', TTL.prices), this.ctx.redis.set(`md:last:price:${row.coinId}`, body, 'EX', LAST_TTL)]).catch(() => {})
        }
      } catch {
        // The provider failed: whatever it last told us is better than nothing, and is marked as old.
        for (const id of missing) {
          const last = await this.ctx.redis.get(`md:last:price:${id}`).catch(() => null)
          if (last) {
            out[id] = JSON.parse(last)
            stale = true
          }
        }
      }
    }
    const times = Object.values(out).map((r) => r.at).sort()
    if (times.length) at = times[0]!
    return { data: out, source: 'coingecko', at, stale }
  }

  listings(q: { page: number; perPage: number; order: 'market_cap_desc' | 'volume_desc' }) {
    return this.keep<MarketRow[]>(`list:${q.order}:${q.perPage}:${q.page}`, TTL.listings, 'coingecko', () => this.cg.getMarketListings(q))
  }

  trending() {
    return this.keep<TrendingRow[]>('trending', TTL.trending, 'coingecko', () => this.cg.getTrendingAssets())
  }

  /** Gainers and losers are read from the 250 largest coins, so a one-hour wonder with no trading is never "top". */
  async movers(kind: 'gainers' | 'losers', limit = 20): Promise<Answer<MarketRow[]>> {
    const top = await this.keep<MarketRow[]>('list:market_cap_desc:250:1', TTL.listings, 'coingecko', () => this.cg.getMarketListings({ page: 1, perPage: 250, order: 'market_cap_desc' }))
    const withMove = top.data.filter((r) => r.change24h !== null)
    withMove.sort((a, b) => (kind === 'gainers' ? b.change24h! - a.change24h! : a.change24h! - b.change24h!))
    return { ...top, data: withMove.slice(0, Math.min(limit, 50)) }
  }

  async overview() {
    const [top, trending] = await Promise.allSettled([this.listings({ page: 1, perPage: 10, order: 'market_cap_desc' }), this.trending()])
    return {
      top: top.status === 'fulfilled' ? top.value : null,
      trending: trending.status === 'fulfilled' ? { ...trending.value, data: trending.value.data.slice(0, 7) } : null,
    }
  }

  status() {
    return { providers: upstreamStats() }
  }

  /* ------------------------------------------------------------------ registry */

  async assets(q: { network?: string; verification?: string; q?: string; limit: number; offset: number }) {
    await this.ready()
    return this.repo.find(q)
  }

  private async mapped(assetIdRaw: string): Promise<{ asset: Asset; coinId: string }> {
    await this.ready()
    const asset = await this.repo.get(assetIdRaw)
    if (!asset) throw notFound('Klyro does not list that asset.')
    if (!asset.providers.coingecko || !asset.coingeckoId) throw new ApiError(404, 'no_market_data', `There is no verified market data for ${asset.symbol} on ${asset.network}.`)
    return { asset, coinId: asset.coingeckoId }
  }

  async asset(assetIdRaw: string) {
    const { asset, coinId } = await this.mapped(assetIdRaw)
    return { asset, details: await this.coin(coinId) }
  }

  /** A coin by its CoinGecko id, for the Market page where rows are coins rather than Klyro assets. */
  coin(coinId: string) {
    return this.keep<AssetDetails>(`details:${coinId}`, TTL.metadata, 'coingecko', () => this.cg.getAssetDetails(coinId))
  }
  coinHistory(coinId: string, period: Period) {
    const short = period === '1h' || period === '24h'
    return this.keep<History>(`hist:${coinId}:${period}`, short ? TTL.history.short : TTL.history.long, 'coingecko', () => this.cg.getHistoricalPrices(coinId, period))
  }

  async assetMarket(assetIdRaw: string) {
    const { asset, coinId } = await this.mapped(assetIdRaw)
    const p = await this.prices([coinId])
    const row = p.data[coinId]
    if (!row) throw unavailable(`No price for ${asset.symbol} right now.`, 'market_data_unavailable')
    return { asset, price: { ...p, data: row } }
  }

  async history(assetIdRaw: string, period: Period) {
    const { asset, coinId } = await this.mapped(assetIdRaw)
    const short = period === '1h' || period === '24h'
    const h = await this.keep<History>(`hist:${coinId}:${period}`, short ? TTL.history.short : TTL.history.long, 'coingecko', () => this.cg.getHistoricalPrices(coinId, period))
    return { asset, history: h }
  }

  /* ------------------------------------------------------------------ GeckoTerminal */

  /** Networks Klyro knows that GeckoTerminal also lists, checked against its live list. */
  async networks() {
    const live = await this.keep<ProviderNetwork[]>('gt:networks', TTL.networks, 'geckoterminal', () => this.gt.getSupportedNetworks())
    const ids = new Set(live.data.map((n) => n.id))
    const data = Object.entries(NETWORKS).map(([id, n]) => ({ id, name: n.name, geckoterminalId: n.gecko, onchainData: !!n.gecko && ids.has(n.gecko) }))
    return { ...live, data }
  }

  private async gecko(networkId: string): Promise<string> {
    const n = (await this.networks()).data.find((x) => x.id === networkId)
    if (!n) throw notFound('Klyro does not know that network.')
    if (!n.onchainData || !n.geckoterminalId) throw new ApiError(404, 'no_onchain_data', `GeckoTerminal has no on-chain market data for ${n.name}.`)
    return n.geckoterminalId
  }

  private address(networkId: string, a: string) {
    const ok = networkId === 'solana' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ : ['ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'bnb', 'monad'].includes(networkId) ? /^0x[0-9a-fA-F]{40}$/ : /^[A-Za-z0-9_:.-]{1,128}$/
    if (!ok.test(a)) throw new ApiError(400, 'bad_address', `That is not a token address on ${networkId}.`)
    return a
  }

  async tokenPrice(networkId: string, address: string) {
    const g = await this.gecko(networkId)
    const a = this.address(networkId, address)
    const key = networkId === 'solana' ? a : a.toLowerCase()
    const price = await this.keep<TokenPrice[]>(`gt:price:${g}:${key}`, TTL.onchain, 'geckoterminal', () => this.gt.getTokenPrices(g, [a]))
    if (!price.data[0]) throw new ApiError(404, 'no_market_data', 'GeckoTerminal has no market for that token.')
    await this.ready()
    const known = await this.repo.get(`${networkId}:${key}`)
    return { token: price.data[0], registry: known, answer: { source: price.source, at: price.at, stale: price.stale } }
  }

  async tokenPools(networkId: string, address: string) {
    const g = await this.gecko(networkId)
    const a = this.address(networkId, address)
    return this.keep<Pool[]>(`gt:pools:${g}:${networkId === 'solana' ? a : a.toLowerCase()}`, TTL.pools, 'geckoterminal', () => this.gt.getTokenPools(g, a))
  }

  async newPools(networkId: string) {
    const g = await this.gecko(networkId)
    return this.keep<Pool[]>(`gt:new:${g}`, TTL.pools, 'geckoterminal', () => this.gt.getNewPools(g))
  }

  async ohlcv(networkId: string, pool: string, q: { timeframe: 'day' | 'hour' | 'minute'; aggregate: number; limit: number }) {
    const g = await this.gecko(networkId)
    if (!/^[A-Za-z0-9_:.-]{1,128}$/.test(pool)) throw new ApiError(400, 'bad_pool', 'That is not a pool address.')
    return this.keep<Candle[]>(`gt:ohlcv:${g}:${pool}:${q.timeframe}:${q.aggregate}:${q.limit}`, TTL.ohlcv, 'geckoterminal', () => this.gt.getPoolOHLCV(g, pool, q))
  }

  /* ------------------------------------------------------------------ portfolio */

  /**
   * An address's real on-chain holdings (read by the same code that powers Balances) at CoinGecko's prices, in exact decimal
   * arithmetic. A holding with no price is listed with no value and left out of the total: it is never counted as zero.
   */
  async valuation(chain: ChainId | 'evm', address: string) {
    const raw = chain === 'evm' ? (await evmEverywhere(this.ctx, address)).holdings : await chainBalances(this.ctx, chain, address)
    return this.value(chain, address, raw)
  }

  /** The valuation itself, from holdings already read: exact maths, one timestamp, unpriced holdings kept out of the total. */
  async value(chain: ChainId | 'evm', address: string, raw: { symbol: string; amount: number; coingeckoId: string; network?: string }[]) {
    const holdings = raw.filter((h) => h.amount > 0)
    const ids = [...new Set(holdings.map((h) => h.coingeckoId).filter(Boolean))]
    const priced = ids.length ? await this.prices(ids).catch(() => null) : null
    let total = '0'
    const lines = holdings.map((h) => {
      const p = priced?.data[h.coingeckoId]
      const amount = plain(h.amount)
      const value = p?.priceUsd ? mulDec(amount, p.priceUsd, 8) : null
      if (value) total = addDec(total, value, 8)
      return { symbol: h.symbol, network: h.network ?? (chain === 'evm' ? null : chain), amount, coingeckoId: h.coingeckoId || null, priceUsd: p?.priceUsd ?? null, priceAt: p?.at ?? null, valueUsd: value }
    })
    const byNetwork = new Map<string, string>()
    for (const l of lines) if (l.valueUsd) byNetwork.set(l.network ?? 'unknown', addDec(byNetwork.get(l.network ?? 'unknown') ?? '0', l.valueUsd, 8))
    return {
      address,
      chain,
      at: new Date().toISOString(),
      stale: !!priced?.stale,
      totalUsd: fromScaled(toScaled(total), 2),
      pricedCount: lines.filter((l) => l.valueUsd).length,
      unpricedCount: lines.filter((l) => !l.valueUsd).length,
      holdings: lines.map((l) => ({ ...l, allocationPct: l.valueUsd && toScaled(total) > 0n ? pctDec(l.valueUsd, total) : null })),
      byNetwork: [...byNetwork].map(([network, valueUsd]) => ({ network, valueUsd, pct: pctDec(valueUsd, total) })),
    }
  }
}
