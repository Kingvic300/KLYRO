/**
 * Market data for portfolio, watchlist and net-worth history (CoinGecko, cached in Redis),
 * and watch-only balances on other chains through public RPCs. Nothing here signs anything.
 */
import { Router } from '../http/router'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { bad, unavailable } from '../lib/errors'

const id = z.string().regex(/^[a-z0-9-]{1,60}$/)

async function cached<T>(ctx: Ctx, key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = await ctx.redis.get(key).catch(() => null)
  if (hit) return JSON.parse(hit) as T
  const v = await fn()
  await ctx.redis.set(key, JSON.stringify(v), 'EX', ttl).catch(() => {})
  return v
}

async function gecko<T>(ctx: Ctx, path: string): Promise<T> {
  const r = await ctx.fetch(`${ctx.cfg.PRICE_API_URL}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
  if (!r.ok) throw unavailable(`Price service answered ${r.status}.`, 'price_unavailable')
  return (await r.json()) as T
}

/* ---------------------------------------------------------------- other chains (watch-only) */

export type ChainId = 'stellar' | 'solana' | 'ethereum' | 'base' | 'starknet' | 'sui'
const RPCS: Record<Exclude<ChainId, 'stellar'>, string> = {
  solana: 'https://api.mainnet-beta.solana.com',
  ethereum: 'https://ethereum-rpc.publicnode.com',
  base: 'https://base-rpc.publicnode.com',
  starknet: 'https://starknet-rpc.publicnode.com',
  sui: 'https://fullnode.mainnet.sui.io:443',
}
const HORIZON = 'https://horizon.stellar.org'
const EVM_USDC: Record<'ethereum' | 'base', string> = { ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' }
const STARK_TOKENS = { ETH: '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7', STRK: '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d' }
const STARK_BALANCE_OF = '0x2e4263afad30923c891518314c3c95dbe830a16874e8abc5777a9a20b54c76e'
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'

export const ADDRESS_FORMATS: Record<ChainId, RegExp> = {
  stellar: /^[GC][A-Z2-7]{55}$/,
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  ethereum: /^0x[0-9a-fA-F]{40}$/,
  base: /^0x[0-9a-fA-F]{40}$/,
  starknet: /^0x[0-9a-fA-F]{1,64}$/,
  sui: /^0x[0-9a-fA-F]{64}$/,
}

async function jsonRpc(ctx: Ctx, url: string, method: string, params: unknown) {
  const r = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) })
  const j = (await r.json()) as { result?: unknown; error?: { message: string } }
  if (j.error) throw new Error(j.error.message)
  return j.result
}
const units = (raw: bigint, decimals: number) => Number(raw) / 10 ** decimals

export interface Holding {
  symbol: string
  amount: number
  coingeckoId: string
}

export async function chainBalances(ctx: Ctx, chain: ChainId, address: string): Promise<Holding[]> {
  if (!ADDRESS_FORMATS[chain].test(address)) throw bad(`That is not a ${chain} address.`, 'network_mismatch')
  switch (chain) {
    case 'stellar': {
      const r = await ctx.fetch(`${HORIZON}/accounts/${address}`, { signal: AbortSignal.timeout(10_000) })
      if (r.status === 404) return []
      const j = (await r.json()) as { balances: { asset_type: string; asset_code?: string; balance: string }[] }
      return j.balances.flatMap((b) => (b.asset_type === 'native' ? [{ symbol: 'XLM', amount: Number(b.balance), coingeckoId: 'stellar' }] : b.asset_code === 'USDC' ? [{ symbol: 'USDC', amount: Number(b.balance), coingeckoId: 'usd-coin' }] : []))
    }
    case 'solana': {
      const r = (await jsonRpc(ctx, RPCS.solana, 'getBalance', [address])) as { value: number }
      return [{ symbol: 'SOL', amount: r.value / 1e9, coingeckoId: 'solana' }]
    }
    case 'ethereum':
    case 'base': {
      const [eth, usdc] = await Promise.all([
        jsonRpc(ctx, RPCS[chain], 'eth_getBalance', [address, 'latest']) as Promise<string>,
        jsonRpc(ctx, RPCS[chain], 'eth_call', [{ to: EVM_USDC[chain], data: `0x70a08231${address.slice(2).toLowerCase().padStart(64, '0')}` }, 'latest']) as Promise<string>,
      ])
      return [
        { symbol: 'ETH', amount: units(BigInt(eth), 18), coingeckoId: 'ethereum' },
        { symbol: 'USDC', amount: units(BigInt(usdc === '0x' ? 0 : usdc), 6), coingeckoId: 'usd-coin' },
      ]
    }
    case 'starknet': {
      const out: Holding[] = []
      for (const [symbol, token] of Object.entries(STARK_TOKENS)) {
        try {
          const r = (await jsonRpc(ctx, RPCS.starknet, 'starknet_call', { request: { contract_address: token, entry_point_selector: STARK_BALANCE_OF, calldata: [address] }, block_id: 'latest' })) as string[]
          out.push({ symbol, amount: units(BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n), 18), coingeckoId: symbol === 'ETH' ? 'ethereum' : 'starknet' })
        } catch {
          out.push({ symbol, amount: 0, coingeckoId: symbol === 'ETH' ? 'ethereum' : 'starknet' })
        }
      }
      return out
    }
    case 'sui': {
      const r = (await jsonRpc(ctx, RPCS.sui, 'suix_getAllBalances', [address])) as { coinType: string; totalBalance: string }[]
      return r.flatMap((b) => (b.coinType === '0x2::sui::SUI' ? [{ symbol: 'SUI', amount: units(BigInt(b.totalBalance), 9), coingeckoId: 'sui' }] : b.coinType === SUI_USDC ? [{ symbol: 'USDC', amount: units(BigInt(b.totalBalance), 6), coingeckoId: 'usd-coin' }] : []))
    }
  }
}

async function ping(ctx: Ctx, chain: ChainId) {
  const t = Date.now()
  try {
    if (chain === 'stellar') {
      const r = await ctx.fetch(HORIZON, { signal: AbortSignal.timeout(8_000) })
      const j = (await r.json()) as { history_latest_ledger: number; core_latest_ledger: number }
      return { chain, ok: r.ok && j.core_latest_ledger - j.history_latest_ledger < 10, latencyMs: Date.now() - t }
    }
    const method = { solana: 'getHealth', ethereum: 'eth_blockNumber', base: 'eth_blockNumber', starknet: 'starknet_blockNumber', sui: 'sui_getLatestCheckpointSequenceNumber' }[chain]
    await jsonRpc(ctx, RPCS[chain], method, [])
    const ms = Date.now() - t
    return { chain, ok: true, latencyMs: ms, degraded: ms > 2_500 }
  } catch (e) {
    return { chain, ok: false, latencyMs: Date.now() - t, error: (e as Error).message.slice(0, 100) }
  }
}

export function marketRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  r.use('*', async (c, next) => {
    await rateLimit(ctx.redis, `mkt:${c.get('ipHash')}`, 120, 60)
    await next()
  })

  /**
   * Naira per US dollar (USDC), for showing balances in naira: Linq's cash-out rate when Linq is on
   * (what the user would actually get), otherwise the market price of USDC in naira.
   */
  r.get('/ngn', async (c) => {
    const v = await cached(ctx, 'mkt:ngn', 120, async () => {
      if (ctx.cfg.LINQ_ENABLED) {
        const { linq } = await import('../stellar/cashout')
        const l = await linq<{ rate?: number }>(ctx, '/b2b/rate', { auth: false }).catch(() => null)
        if (typeof l?.rate === 'number' && l.rate > 100 && l.rate < 100_000) return { rate: l.rate, source: 'linq' as const }
      }
      const g = await gecko<{ 'usd-coin'?: { ngn?: number } }>(ctx, '/simple/price?ids=usd-coin&vs_currencies=ngn')
      const rate = g['usd-coin']?.ngn
      if (typeof rate !== 'number' || rate < 100) throw unavailable('The naira rate is not available right now.', 'rate_unavailable')
      return { rate, source: 'market' as const }
    })
    return c.json(v)
  })

  /** Spot prices in USD and 24h change. */
  r.get('/prices', async (c) => {
    const q = query(c, z.object({ ids: z.string().regex(/^[a-z0-9,-]{1,400}$/) }))
    const ids = [...new Set(q.ids.split(','))].slice(0, 30).sort().join(',')
    try {
      return c.json(await cached(ctx, `mkt:p:${ids}`, 60, () => gecko<Record<string, { usd: number; usd_24h_change?: number }>>(ctx, `/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`)))
    } catch (e) {
      // The free price API rate-limits; never leave a balance unpriced when a fallback exists.
      const out: Record<string, { usd: number }> = {}
      for (const coin of ids.split(',')) {
        const p = await usdPrice(ctx, coin)
        if (p !== null) out[coin] = { usd: p }
      }
      if (!Object.keys(out).length) throw e
      return c.json(out)
    }
  })

  /** Daily USD prices for net-worth history, P&L and watchlist charts. */
  r.get('/history/:id', async (c) => {
    const coin = id.parse(c.req.param('id'))
    const q = query(c, z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }))
    const v = await cached(ctx, `mkt:h:${coin}:${q.days}`, 900, async () => {
      const j = await gecko<{ prices: [number, number][] }>(ctx, `/coins/${coin}/market_chart?vs_currency=usd&days=${q.days}&interval=daily`)
      return { id: coin, prices: j.prices }
    })
    return c.json(v)
  })

  /** Token discovery: search coins, with the chains each one is on. */
  r.get('/search', async (c) => {
    const q = query(c, z.object({ q: z.string().min(1).max(40) }))
    const v = await cached(ctx, `mkt:s:${q.q.toLowerCase()}`, 3600, async () => {
      const j = await gecko<{ coins: { id: string; name: string; symbol: string; market_cap_rank: number | null; thumb: string }[] }>(ctx, `/search?query=${encodeURIComponent(q.q)}`)
      return { coins: j.coins.slice(0, 15).map((x) => ({ id: x.id, name: x.name, symbol: x.symbol, rank: x.market_cap_rank, thumb: x.thumb, verified: x.market_cap_rank !== null && x.market_cap_rank <= 500 })) }
    })
    return c.json(v)
  })

  /** Watch-only balances of an address on another chain. */
  r.get('/balances', async (c) => {
    const q = query(c, z.object({ chain: z.enum(['stellar', 'solana', 'ethereum', 'base', 'starknet', 'sui']), address: z.string().min(10).max(80) }))
    const holdings = await cached(ctx, `mkt:b:${q.chain}:${q.address}`, 30, () => chainBalances(ctx, q.chain, q.address))
    return c.json({ chain: q.chain, address: q.address, holdings })
  })

  /** RPC health of every chain the app reads. */
  r.get('/chains/health', async (c) => {
    const v = await cached(ctx, 'mkt:health', 30, () => Promise.all((['stellar', 'solana', 'ethereum', 'base', 'starknet', 'sui'] as ChainId[]).map((x) => ping(ctx, x))))
    return c.json({ chains: v })
  })
  return r
}

/** USD price of one coin (cached 60 s); null when the price service is down. */
export async function usdPrice(ctx: Ctx, coin: string): Promise<number | null> {
  if (coin === 'usd-coin') return 1
  try {
    const v = await cached(ctx, `mkt:p:${coin}`, 60, () => gecko<Record<string, { usd: number }>>(ctx, `/simple/price?ids=${coin}&vs_currencies=usd`))
    const p = v[coin]?.usd
    if (p) await ctx.redis.set(`mkt:last:${coin}`, String(p), 'EX', 7 * 86_400).catch(() => {})
    return p ?? null
  } catch {
    // XLM has a native fallback: the mid price of XLM/USDC on Stellar's own DEX.
    if (coin === 'stellar') {
      const dex = await xlmFromDex(ctx)
      if (dex) return dex
    }
    const last = await ctx.redis.get(`mkt:last:${coin}`).catch(() => null)
    return last ? Number(last) : null
  }
}

async function xlmFromDex(ctx: Ctx): Promise<number | null> {
  try {
    const r = await ctx.fetch(`${HORIZON}/order_book?selling_asset_type=native&buying_asset_type=credit_alphanum4&buying_asset_code=USDC&buying_asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN&limit=1`, { signal: AbortSignal.timeout(8_000) })
    const j = (await r.json()) as { bids: { price: string }[]; asks: { price: string }[] }
    const bid = Number(j.bids[0]?.price)
    const ask = Number(j.asks[0]?.price)
    return bid > 0 && ask > 0 ? (bid + ask) / 2 : null
  } catch {
    return null
  }
}
