/** CoinGecko as a market data provider: listed coins' prices, market data and history. */
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { Upstream } from '../http'
import { plain } from '../money'
import type { AssetDetails, History, MarketProvider, MarketRow, Period, TrendingRow } from '../types'

const num = z.number().nullable().optional()
const price = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? plain(v) : null)
const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

const marketRow = z.object({
  id: z.string(),
  symbol: z.string(),
  name: z.string(),
  image: z.string().nullable().optional(),
  market_cap_rank: z.number().nullable().optional(),
  current_price: num,
  market_cap: num,
  total_volume: num,
  high_24h: num,
  low_24h: num,
  price_change_percentage_1h_in_currency: num,
  price_change_percentage_24h_in_currency: num,
  price_change_percentage_7d_in_currency: num,
  price_change_percentage_30d_in_currency: num,
  price_change_percentage_24h: num,
})

/** A link is shown only if it is a plain https address. */
const safeUrl = (u: unknown): string | null => {
  if (typeof u !== 'string') return null
  try {
    const x = new URL(u)
    return x.protocol === 'https:' ? x.toString() : null
  } catch {
    return null
  }
}
/** Descriptions arrive as HTML from a third party: keep the words, drop the markup. */
/** Plain text from CoinGecko's HTML, at most `max` characters, ending on a whole sentence (or word), never mid-word. */
export const text = (html: unknown, max = 1200) => {
  if (typeof html !== 'string') return ''
  const t = html
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
  if (end > max * 0.5) return cut.slice(0, end + 1)
  return `${cut.slice(0, cut.lastIndexOf(' '))}…`
}

const DAYS: Record<Exclude<Period, '1h'>, string> = { '24h': '1', '7d': '7', '30d': '30', '90d': '90', '1y': '365', all: 'max' }

export class CoinGeckoProvider implements MarketProvider {
  readonly name = 'coingecko'
  private http: Upstream
  private fallback: Upstream
  constructor(private readonly ctx: Ctx, private readonly clock: () => number = () => Date.now()) {
    this.http = new Upstream('coingecko', ctx.fetch)
    this.fallback = new Upstream('coingecko-public', ctx.fetch)
  }

  /** The Pro API when a key is set, and the public one when there is none or the key stops working. */
  private async get<T>(path: string): Promise<T> {
    const key = this.ctx.cfg.COINGECKO_API_KEY
    if (key) {
      try {
        return await this.http.json<T>(`${this.ctx.cfg.COINGECKO_API_BASE_URL ?? 'https://pro-api.coingecko.com/api/v3'}${path}`, { 'x-cg-pro-api-key': key })
      } catch {
        /* fall through to the public tier */
      }
    }
    return this.fallback.json<T>(`${this.ctx.cfg.PRICE_API_URL}${path}`)
  }

  private row(r: z.infer<typeof marketRow>): MarketRow {
    return {
      coinId: r.id,
      symbol: r.symbol.toUpperCase(),
      name: r.name,
      image: safeUrl(r.image),
      rank: r.market_cap_rank ?? null,
      priceUsd: price(r.current_price),
      change1h: pct(r.price_change_percentage_1h_in_currency),
      change24h: pct(r.price_change_percentage_24h_in_currency ?? r.price_change_percentage_24h),
      change7d: pct(r.price_change_percentage_7d_in_currency),
      change30d: pct(r.price_change_percentage_30d_in_currency),
      marketCapUsd: price(r.market_cap),
      volume24hUsd: price(r.total_volume),
      high24hUsd: price(r.high_24h),
      low24hUsd: price(r.low_24h),
      at: new Date(this.clock()).toISOString(),
      source: 'coingecko',
    }
  }

  async getAssetPrices(coinIds: string[]) {
    if (!coinIds.length) return []
    const rows = z.array(marketRow).parse(await this.get(`/coins/markets?vs_currency=usd&ids=${coinIds.join(',')}&per_page=250&price_change_percentage=1h,24h,7d,30d`))
    return rows.map((r) => this.row(r))
  }

  async getMarketListings(q: { page: number; perPage: number; order: 'market_cap_desc' | 'volume_desc' }) {
    const rows = z.array(marketRow).parse(await this.get(`/coins/markets?vs_currency=usd&order=${q.order}&per_page=${q.perPage}&page=${q.page}&price_change_percentage=1h,24h,7d,30d`))
    return rows.map((r) => this.row(r))
  }

  async getTrendingAssets(): Promise<TrendingRow[]> {
    const j = z
      .object({ coins: z.array(z.object({ item: z.object({ id: z.string(), symbol: z.string(), name: z.string(), thumb: z.string().nullable().optional(), market_cap_rank: z.number().nullable().optional(), data: z.object({ price: z.union([z.number(), z.string()]).nullable().optional() }).partial().optional() }) })) })
      .parse(await this.get('/search/trending'))
    const at = new Date(this.clock()).toISOString()
    return j.coins.map(({ item }) => {
      const p = item.data?.price
      return { coinId: item.id, symbol: item.symbol.toUpperCase(), name: item.name, image: safeUrl(item.thumb), rank: item.market_cap_rank ?? null, priceUsd: typeof p === 'number' ? plain(p) : typeof p === 'string' && /^[\d.]+$/.test(p) ? p : null, at, source: 'coingecko' as const }
    })
  }

  async getAssetDetails(coinId: string): Promise<AssetDetails> {
    const j = z
      .object({
        id: z.string(),
        name: z.string(),
        symbol: z.string(),
        description: z.object({ en: z.string().optional() }).partial().optional(),
        image: z.object({ large: z.string().optional() }).partial().optional(),
        market_cap_rank: z.number().nullable().optional(),
        links: z.object({ homepage: z.array(z.string()).optional(), whitepaper: z.string().nullable().optional(), blockchain_site: z.array(z.string()).optional(), subreddit_url: z.string().nullable().optional() }).partial().optional(),
        market_data: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(await this.get(`/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`))
    const m = (j.market_data ?? {}) as Record<string, any>
    const usd = (o: unknown) => price((o as Record<string, unknown> | undefined)?.usd)
    const ext = (k: 'ath' | 'atl') => {
      const v = usd(m[k])
      const at = (m[`${k}_date`] as Record<string, string> | undefined)?.usd
      return v && at ? { usd: v, at, changePct: pct((m[`${k}_change_percentage`] as Record<string, unknown> | undefined)?.usd) } : null
    }
    return {
      coinId: j.id,
      name: j.name,
      symbol: j.symbol.toUpperCase(),
      image: safeUrl(j.image?.large),
      description: text(j.description?.en),
      rank: j.market_cap_rank ?? null,
      priceUsd: usd(m.current_price),
      marketCapUsd: usd(m.market_cap),
      fullyDilutedUsd: usd(m.fully_diluted_valuation),
      volume24hUsd: usd(m.total_volume),
      circulatingSupply: price(m.circulating_supply),
      totalSupply: price(m.total_supply),
      maxSupply: price(m.max_supply),
      ath: ext('ath'),
      atl: ext('atl'),
      performance: { h1: pct(m.price_change_percentage_1h_in_currency?.usd), h24: pct(m.price_change_percentage_24h), d7: pct(m.price_change_percentage_7d), d30: pct(m.price_change_percentage_30d), y1: pct(m.price_change_percentage_1y) },
      links: { homepage: safeUrl(j.links?.homepage?.find(Boolean)), whitepaper: safeUrl(j.links?.whitepaper), explorers: (j.links?.blockchain_site ?? []).map(safeUrl).filter((u): u is string => !!u).slice(0, 3), subreddit: safeUrl(j.links?.subreddit_url) },
      at: new Date(this.clock()).toISOString(),
      source: 'coingecko',
    }
  }

  async getHistoricalPrices(coinId: string, period: Period): Promise<History> {
    const id = encodeURIComponent(coinId)
    const path = period === '1h' ? `/coins/${id}/market_chart/range?vs_currency=usd&from=${Math.floor(this.clock() / 1000) - 3600}&to=${Math.floor(this.clock() / 1000)}` : `/coins/${id}/market_chart?vs_currency=usd&days=${DAYS[period]}`
    const j = z.object({ prices: z.array(z.tuple([z.number(), z.number()])) }).parse(await this.get(path))
    return { coinId, period, points: j.prices.map(([t, p]) => ({ t, p: plain(p) })), at: new Date(this.clock()).toISOString(), source: 'coingecko' }
  }
}
