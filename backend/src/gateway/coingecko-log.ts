/**
 * A record of what Klyro asks CoinGecko, so the app can show it (the /coingecko page). Only the shape of each call is kept:
 * addresses, token lists and search words are replaced by placeholders, so nothing about a person's wallet or search is shown.
 */
import type { Ctx } from '../configuration/context'

const RECENT = 'cg:recent'
const DAY = (d = new Date()) => `cg:day:${d.toISOString().slice(0, 10)}`

/** The endpoint as a pattern: no mint, pool, coin or query string. */
export function templatePath(path: string) {
  const p = path.split('?')[0]!
  return p
    .replace(/\/tokens\/multi\/[^/]+/, '/tokens/multi/{mints}')
    .replace(/\/tokens\/(?!multi\b)[^/]+/, '/tokens/{mint}')
    .replace(/\/pools\/[^/]+/, '/pools/{pool}')
    .replace(/^\/coins\/[^/]+/, '/coins/{coin}')
}

export function featureOf(template: string) {
  if (template.includes('/tokens/multi/')) return 'Solana portfolio'
  if (template.includes('/ohlcv/')) return 'Solana price history'
  if (template.includes('/onchain/networks/solana/tokens/')) return 'Sell check'
  if (template.startsWith('/coins/')) return 'Charts and the naira rate'
  if (template.startsWith('/search')) return 'Token search'
  if (template.startsWith('/simple/price')) return 'Prices, balances and fees'
  return 'Other'
}

export async function logCall(ctx: Ctx, path: string, tier: 'pro' | 'public', status: number, ms: number) {
  try {
    const tpl = templatePath(path)
    const feature = featureOf(tpl)
    await ctx.redis
      .multi()
      .lpush(RECENT, JSON.stringify({ at: new Date().toISOString(), feature, path: tpl, tier, status, ms }))
      .ltrim(RECENT, 0, 99)
      .hincrby(DAY(), feature, 1)
      .expire(DAY(), 14 * 86_400)
      .exec()
  } catch {
    /* a log that fails never fails the price lookup */
  }
}

const CACHE = (d = new Date()) => `cg:cache:${d.toISOString().slice(0, 10)}`

/** Counts one price read answered from the saved copy (hit) or by asking CoinGecko (miss), for the cache hit rate. */
export async function cacheTick(ctx: Ctx, hit: boolean) {
  try {
    await ctx.redis.multi().hincrby(CACHE(), hit ? 'hit' : 'miss', 1).expire(CACHE(), 14 * 86_400).exec()
  } catch {
    /* counting never fails a lookup */
  }
}

export interface CallRecord {
  at: string
  feature: string
  path: string
  tier: 'pro' | 'public'
  status: number
  ms: number
}

export async function activity(ctx: Ctx) {
  const [rows, byFeature] = await Promise.all([ctx.redis.lrange(RECENT, 0, 29).catch(() => []), ctx.redis.hgetall(DAY()).catch(() => ({}))])
  const recent = rows.flatMap((r) => {
    try {
      return [JSON.parse(r) as CallRecord]
    } catch {
      return []
    }
  })
  const back = Array.from({ length: 7 }, (_, i) => new Date(Date.now() - (6 - i) * 86_400_000))
  const perDay = await Promise.all(
    back.map(async (d) => {
      const [calls, cache] = await Promise.all([ctx.redis.hgetall(DAY(d)).catch((): Record<string, string> => ({})), ctx.redis.hgetall(CACHE(d)).catch((): Record<string, string> => ({}))])
      return { day: d.toISOString().slice(0, 10), calls: Object.values(calls).reduce((a, v) => a + Number(v), 0), hits: Number(cache.hit ?? 0), misses: Number(cache.miss ?? 0) }
    }),
  )
  const counts = Object.fromEntries(Object.entries(byFeature).map(([k, v]) => [k, Number(v)]))
  return { recent, today: { day: new Date().toISOString().slice(0, 10), total: Object.values(counts).reduce((a, b) => a + b, 0), byFeature: counts }, days: perDay }
}

/** What Klyro uses CoinGecko for, and the exact endpoints behind each, as the code calls them. */
export const FEATURES = [
  { name: 'Solana portfolio', where: '/solana', what: 'Paste any Solana address and see every token it holds, priced from CoinGecko on-chain data. This includes small tokens with no exchange listing.', endpoints: ['/onchain/networks/solana/tokens/multi/{mints}'] },
  { name: 'Sell check', where: '/solana', what: 'Can this token really be cashed out? The sale is estimated from the money pooled behind the token, and CoinGecko flags honeypots, mint and freeze rights, how few wallets hold most of it, and how new its market is.', endpoints: ['/onchain/networks/solana/tokens/{mint}', '/onchain/networks/solana/tokens/{mint}/pools', '/onchain/networks/solana/tokens/{mint}/info'] },
  { name: 'Solana price history', where: '/solana', what: 'The price chart of a Solana token, from its main pool.', endpoints: ['/onchain/networks/solana/pools/{pool}/ohlcv/day'] },
  { name: 'Prices, balances and fees', where: '/app/portfolio', what: 'Wallet balances in dollars and naira, and the dollar price of gas coins that sets what a network fee costs.', endpoints: ['/simple/price'] },
  { name: 'Charts and the naira rate', where: '/app/rates', what: 'Price charts and the dollar-to-naira history behind the rates screen.', endpoints: ['/coins/{coin}/market_chart'] },
  { name: 'Token search', where: '/app/portfolio', what: 'Search any coin to follow its price.', endpoints: ['/search'] },
] as const
