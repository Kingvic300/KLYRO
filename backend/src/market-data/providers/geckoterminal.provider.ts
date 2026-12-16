import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { Upstream } from '../http'
import { plain } from '../money'
import type { Candle, OnchainProvider, Pool, ProviderNetwork, TokenPrice } from '../types'

const str = z.string().nullable().optional()
const dec = (v: unknown) => (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? v : null)
const pct = (v: unknown) => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : null
}
/** A path piece from outside is never trusted: a network id or a pool address is letters, digits, dashes, colons and underscores. */
const piece = (s: string) => {
  if (!/^[A-Za-z0-9_:.-]{1,128}$/.test(s)) throw new Error('bad identifier')
  return encodeURIComponent(s)
}

const poolSchema = z.object({ id: z.string(), attributes: z.object({ name: str, address: str, base_token_price_usd: str, reserve_in_usd: str, pool_created_at: str, volume_usd: z.object({ h24: str }).partial().optional(), price_change_percentage: z.object({ h24: str }).partial().optional() }), relationships: z.object({ dex: z.object({ data: z.object({ id: z.string() }).nullable().optional() }).partial().optional() }).partial().optional() })

/** GeckoTerminal's own API (not CoinGecko's /onchain): free, about 30 calls a minute, so callers cache hard. */
export class GeckoTerminalProvider implements OnchainProvider {
  readonly name = 'geckoterminal'
  private http: Upstream
  constructor(private readonly ctx: Ctx, private readonly clock: () => number = () => Date.now()) {
    this.http = new Upstream('geckoterminal', ctx.fetch)
  }
  private get<T>(path: string) {
    return this.http.json<T>(`${this.ctx.cfg.GECKOTERMINAL_API_BASE_URL}${path}`)
  }
  private at() {
    return new Date(this.clock()).toISOString()
  }

  async getSupportedNetworks(): Promise<ProviderNetwork[]> {
    const out: ProviderNetwork[] = []
    for (let page = 1; page <= 10; page++) {
      const j = z.object({ data: z.array(z.object({ id: z.string(), attributes: z.object({ name: z.string(), coingecko_asset_platform_id: str }) })) }).parse(await this.get(`/networks?page=${page}`))
      out.push(...j.data.map((n) => ({ id: n.id, name: n.attributes.name, coingeckoPlatform: n.attributes.coingecko_asset_platform_id ?? null })))
      if (j.data.length < 100) break
    }
    return out
  }

  async getTokenPrices(network: string, addresses: string[]): Promise<TokenPrice[]> {
    if (!addresses.length) return []
    const list = addresses.slice(0, 30).map(piece).join(',')
    const j = z.object({ data: z.array(z.object({ attributes: z.object({ address: z.string(), price_usd: str, total_reserve_in_usd: str, volume_usd: z.object({ h24: str }).partial().optional() }) })) }).parse(await this.get(`/networks/${piece(network)}/tokens/multi/${list}`))
    return j.data.map((d) => ({ network, address: d.attributes.address, priceUsd: dec(d.attributes.price_usd), volume24hUsd: dec(d.attributes.volume_usd?.h24), liquidityUsd: dec(d.attributes.total_reserve_in_usd), at: this.at(), source: 'geckoterminal' as const }))
  }

  private pools(j: { data: z.infer<typeof poolSchema>[] }): Pool[] {
    return j.data.map((p) => ({
      address: p.attributes.address ?? p.id,
      name: p.attributes.name ?? '',
      dex: p.relationships?.dex?.data?.id ?? null,
      baseTokenPriceUsd: dec(p.attributes.base_token_price_usd),
      liquidityUsd: dec(p.attributes.reserve_in_usd),
      volume24hUsd: dec(p.attributes.volume_usd?.h24),
      priceChange24h: pct(p.attributes.price_change_percentage?.h24),
      createdAt: p.attributes.pool_created_at ?? null,
      at: this.at(),
      source: 'geckoterminal' as const,
    }))
  }

  async getTokenPools(network: string, address: string) {
    return this.pools(z.object({ data: z.array(poolSchema) }).parse(await this.get(`/networks/${piece(network)}/tokens/${piece(address)}/pools?page=1`)))
  }
  async getNewPools(network: string) {
    return this.pools(z.object({ data: z.array(poolSchema) }).parse(await this.get(`/networks/${piece(network)}/new_pools?page=1`)))
  }

  async getPoolOHLCV(network: string, pool: string, q: { timeframe: 'day' | 'hour' | 'minute'; aggregate: number; limit: number }): Promise<Candle[]> {
    const j = z.object({ data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.array(z.number())) }) }) }).parse(await this.get(`/networks/${piece(network)}/pools/${piece(pool)}/ohlcv/${q.timeframe}?aggregate=${q.aggregate}&limit=${Math.min(q.limit, 1000)}`))
    return j.data.attributes.ohlcv_list.filter((c) => c.length >= 6).map(([t, o, h, l, c, v]) => ({ t: t!, o: plain(o!), h: plain(h!), l: plain(l!), c: plain(c!), v: plain(v!) }))
  }
}
