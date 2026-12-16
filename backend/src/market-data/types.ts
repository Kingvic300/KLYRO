/** What the providers return after normalising, and what the interfaces promise. Prices are decimal strings, never floats. */
export type Period = '1h' | '24h' | '7d' | '30d' | '90d' | '1y' | 'all'
export const PERIODS: Period[] = ['1h', '24h', '7d', '30d', '90d', '1y', 'all']

export interface MarketRow {
  coinId: string
  symbol: string
  name: string
  image: string | null
  rank: number | null
  priceUsd: string | null
  change1h: number | null
  change24h: number | null
  change7d: number | null
  change30d: number | null
  marketCapUsd: string | null
  volume24hUsd: string | null
  high24hUsd: string | null
  low24hUsd: string | null
  at: string
  source: 'coingecko'
}

export interface TrendingRow {
  coinId: string
  symbol: string
  name: string
  image: string | null
  rank: number | null
  priceUsd: string | null
  at: string
  source: 'coingecko'
}

export interface AssetDetails {
  coinId: string
  name: string
  symbol: string
  image: string | null
  description: string
  rank: number | null
  priceUsd: string | null
  marketCapUsd: string | null
  fullyDilutedUsd: string | null
  volume24hUsd: string | null
  circulatingSupply: string | null
  totalSupply: string | null
  maxSupply: string | null
  ath: { usd: string; at: string; changePct: number | null } | null
  atl: { usd: string; at: string; changePct: number | null } | null
  performance: { h1: number | null; h24: number | null; d7: number | null; d30: number | null; y1: number | null }
  links: { homepage: string | null; whitepaper: string | null; explorers: string[]; subreddit: string | null }
  at: string
  source: 'coingecko'
}

export interface PricePoint {
  t: number
  p: string
}
export interface History {
  coinId: string
  period: Period
  points: PricePoint[]
  at: string
  source: 'coingecko'
}

export interface Pool {
  address: string
  name: string
  dex: string | null
  baseTokenPriceUsd: string | null
  liquidityUsd: string | null
  volume24hUsd: string | null
  priceChange24h: number | null
  createdAt: string | null
  at: string
  source: 'geckoterminal'
}
export interface TokenPrice {
  network: string
  address: string
  priceUsd: string | null
  volume24hUsd: string | null
  liquidityUsd: string | null
  at: string
  source: 'geckoterminal'
}
export interface Candle {
  t: number
  o: string
  h: string
  l: string
  c: string
  v: string
}
export interface ProviderNetwork {
  id: string
  name: string
  coingeckoPlatform: string | null
}

/** What a global market data provider can do. A provider need not do all of it. */
export interface MarketProvider {
  readonly name: string
  getAssetPrices(coinIds: string[]): Promise<MarketRow[]>
  getMarketListings(q: { page: number; perPage: number; order: 'market_cap_desc' | 'volume_desc' }): Promise<MarketRow[]>
  getTrendingAssets(): Promise<TrendingRow[]>
  getAssetDetails(coinId: string): Promise<AssetDetails>
  getHistoricalPrices(coinId: string, period: Period): Promise<History>
}

/** What an on-chain provider can do: tokens and pools addressed by network and contract. */
export interface OnchainProvider {
  readonly name: string
  getSupportedNetworks(): Promise<ProviderNetwork[]>
  getTokenPrices(network: string, addresses: string[]): Promise<TokenPrice[]>
  getTokenPools(network: string, address: string): Promise<Pool[]>
  getNewPools(network: string): Promise<Pool[]>
  getPoolOHLCV(network: string, pool: string, q: { timeframe: 'day' | 'hour' | 'minute'; aggregate: number; limit: number }): Promise<Candle[]>
}
