import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { Upstream, resetUpstreams } from '../src/market-data/http'
import { addDec, cmpDec, fromUnits, mulDec, pctDec, plain } from '../src/market-data/money'
import { CoinGeckoProvider } from '../src/market-data/providers/coingecko.provider'
import { GeckoTerminalProvider } from '../src/market-data/providers/geckoterminal.provider'
import { MarketDataService } from '../src/market-data/market-data.service'
import type { MarketProvider } from '../src/market-data/types'
import { NETWORKS, assetId, seedAssets } from '../src/market-data/registry'
import { closeCtx, testCtx } from './helpers'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const withFetch = (ctx: Ctx, fetch: typeof globalThis.fetch, cfg: Partial<Ctx['cfg']> = {}): Ctx => ({ ...ctx, fetch, cfg: { ...ctx.cfg, ...cfg } })

let ctx: Ctx
beforeAll(async () => {
  ctx = await testCtx()
})
afterAll(() => closeCtx(ctx))
beforeEach(async () => {
  resetUpstreams()
  await ctx.redis.flushdb()
})

const marketRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, symbol: id.slice(0, 3), name: id, image: 'https://img.example/x.png', market_cap_rank: 1, current_price: 2, market_cap: 100, total_volume: 10, high_24h: 3, low_24h: 1, price_change_percentage_24h_in_currency: 1.5, ...extra })

describe('exact money maths', () => {
  it('does not drift the way floats do', () => {
    expect(0.1 + 0.2).not.toBe(0.3)
    expect(addDec('0.1', '0.2')).toBe('0.3')
    expect(mulDec('3', '0.1')).toBe('0.3')
    expect(mulDec('1234.5678', '0.00000029')).toBe('0.00035802')
  })
  it('reads exponent notation and raw units', () => {
    expect(plain(2.9e-7)).toBe('0.00000029')
    expect(fromUnits(1234567n, 7)).toBe('0.1234567')
    expect(fromUnits(1_000_000_000_000_000_000n, 18)).toBe('1')
  })
  it('turns shares into percentages and compares', () => {
    expect(pctDec('25', '200')).toBe('12.5')
    expect(pctDec('1', '0')).toBe('0')
    expect(cmpDec('1.10', '1.1')).toBe(0)
    expect(cmpDec('2', '10')).toBe(-1)
  })
})

describe('the request layer', () => {
  it('retries a failure, then succeeds', async () => {
    const f = vi.fn().mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json({ ok: 1 }))
    const u = new Upstream('t1', f as never, { sleep: async () => {}, retries: 2 })
    expect(await u.json('https://x.test/a')).toEqual({ ok: 1 })
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('does not retry a refusal, and counts a rate limit', async () => {
    const f = vi.fn().mockResolvedValue(json({}, 404))
    const u = new Upstream('t2', f as never, { sleep: async () => {} })
    await expect(u.json('https://x.test/a')).rejects.toThrow('404')
    expect(f).toHaveBeenCalledTimes(1)
    const g = vi.fn().mockResolvedValue(json({}, 429))
    const v = new Upstream('t3', g as never, { sleep: async () => {}, retries: 1 })
    await expect(v.json('https://x.test/a')).rejects.toThrow('429')
    expect(v.stats().rateLimited).toBe(2)
  })
  it('asks the same URL once while it is in flight', async () => {
    let n = 0
    const f = vi.fn(async () => {
      n++
      await new Promise((r) => setTimeout(r, 20))
      return json({ n })
    })
    const u = new Upstream('t4', f as never, { sleep: async () => {} })
    const [a, b] = await Promise.all([u.json('https://x.test/same'), u.json('https://x.test/same')])
    expect(a).toEqual(b)
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('opens the breaker after repeated failures and answers without calling out', async () => {
    const f = vi.fn().mockResolvedValue(json({}, 500))
    let t = 0
    const u = new Upstream('t5', f as never, { sleep: async () => {}, retries: 0, breakAfter: 2, breakForMs: 1000, now: () => t })
    await expect(u.json('https://x.test/1')).rejects.toThrow()
    await expect(u.json('https://x.test/2')).rejects.toThrow()
    const before = f.mock.calls.length
    await expect(u.json('https://x.test/3')).rejects.toThrow('paused')
    expect(f.mock.calls.length).toBe(before)
    expect(u.stats().state).toBe('open')
    t = 2000
    expect(u.stats().state).toBe('closed')
  })
})

describe('CoinGecko provider', () => {
  it('sends the key to the Pro API and never to the public one', async () => {
    const seen: { url: string; key: string | null }[] = []
    const f = (async (url: string, init?: RequestInit) => {
      seen.push({ url, key: new Headers(init?.headers).get('x-cg-pro-api-key') })
      return json([marketRow('bitcoin')])
    }) as never
    const p = new CoinGeckoProvider(withFetch(ctx, f, { COINGECKO_API_KEY: 'k-test', COINGECKO_API_BASE_URL: undefined }))
    await p.getAssetPrices(['bitcoin'])
    expect(seen[0]).toMatchObject({ key: 'k-test' })
    expect(seen[0]!.url.startsWith('https://pro-api.coingecko.com/api/v3/')).toBe(true)
    resetUpstreams()
    seen.length = 0
    const q = new CoinGeckoProvider(withFetch(ctx, f, { COINGECKO_API_KEY: undefined }))
    await q.getAssetPrices(['bitcoin'])
    expect(seen[0]!.key).toBeNull()
  })

  it('falls back to the public API when the key is refused', async () => {
    const f = (async (url: string) => (url.includes('pro-api') ? json({}, 401) : json([marketRow('bitcoin')]))) as never
    const p = new CoinGeckoProvider(withFetch(ctx, f, { COINGECKO_API_KEY: 'bad' }))
    expect((await p.getAssetPrices(['bitcoin']))[0]!.coinId).toBe('bitcoin')
  })

  it('normalises prices to decimal strings with the changes it was given', async () => {
    const f = (async () => json([marketRow('shiba', { current_price: 2.9e-7, price_change_percentage_1h_in_currency: -0.4, price_change_percentage_7d_in_currency: 9, price_change_percentage_30d_in_currency: null })])) as never
    const [r] = await new CoinGeckoProvider(withFetch(ctx, f)).getAssetPrices(['shiba'])
    expect(r).toMatchObject({ priceUsd: '0.00000029', change1h: -0.4, change24h: 1.5, change7d: 9, change30d: null, source: 'coingecko' })
  })

  it('refuses a malformed answer rather than passing it on', async () => {
    const f = (async () => json([{ id: 'x' }])) as never
    await expect(new CoinGeckoProvider(withFetch(ctx, f)).getAssetPrices(['x'])).rejects.toThrow()
  })

  it('cleans descriptions and drops unsafe links', async () => {
    const f = (async () =>
      json({ id: 'bitcoin', name: 'Bitcoin', symbol: 'btc', description: { en: '<a href="javascript:alert(1)">Bitcoin</a> is <script>x</script>money' }, image: { large: 'https://img.example/b.png' }, links: { homepage: ['http://insecure.example', ''], whitepaper: 'javascript:alert(1)', blockchain_site: ['https://explorer.example', 'ftp://nope'] }, market_data: { current_price: { usd: 43000 }, ath: { usd: 126000 }, ath_date: { usd: '2025-10-06T10:57:42.000Z' }, ath_change_percentage: { usd: -65 }, max_supply: null } })) as never
    const d = await new CoinGeckoProvider(withFetch(ctx, f)).getAssetDetails('bitcoin')
    expect(d.description).not.toMatch(/[<>]/)
    expect(d.links).toMatchObject({ homepage: null, whitepaper: null, explorers: ['https://explorer.example/'] })
    expect(d).toMatchObject({ priceUsd: '43000', maxSupply: null, ath: { usd: '126000' } })
  })

  it('asks the range endpoint for one hour and the days endpoint for the rest', async () => {
    const urls: string[] = []
    const f = (async (u: string) => (urls.push(u), json({ prices: [[1, 2.5], [2, 2.6]] }))) as never
    const p = new CoinGeckoProvider(withFetch(ctx, f), () => 1_700_000_000_000)
    await p.getHistoricalPrices('bitcoin', '1h')
    await p.getHistoricalPrices('bitcoin', '1y')
    await p.getHistoricalPrices('bitcoin', 'all')
    expect(urls[0]).toContain('market_chart/range?vs_currency=usd&from=1699996400&to=1700000000')
    expect(urls[1]).toContain('days=365')
    expect(urls[2]).toContain('days=max')
  })
})

describe('GeckoTerminal provider', () => {
  const pool = { id: 'solana_abc', attributes: { name: 'A / B', address: 'abc', base_token_price_usd: '1.5', reserve_in_usd: '5000.25', pool_created_at: '2026-01-01T00:00:00Z', volume_usd: { h24: '100' }, price_change_percentage: { h24: '-2.5' } }, relationships: { dex: { data: { id: 'raydium' } } } }

  it('lists networks and finds Stellar, Sui and Starknet in its own answer', async () => {
    const f = (async () => json({ data: [{ id: 'stellar', attributes: { name: 'Stellar', coingecko_asset_platform_id: 'stellar' } }, { id: 'sui-network', attributes: { name: 'Sui Network', coingecko_asset_platform_id: 'sui' } }, { id: 'starknet-alpha', attributes: { name: 'Starknet', coingecko_asset_platform_id: 'starknet' } }] })) as never
    const nets = await new GeckoTerminalProvider(withFetch(ctx, f)).getSupportedNetworks()
    expect(nets.map((n) => n.id)).toEqual(['stellar', 'sui-network', 'starknet-alpha'])
    for (const k of ['stellar', 'sui', 'starknet']) expect(nets.some((n) => n.id === NETWORKS[k]!.gecko)).toBe(true)
  })

  it('normalises pools and keeps prices as decimal strings', async () => {
    const f = (async () => json({ data: [pool] })) as never
    const [p] = await new GeckoTerminalProvider(withFetch(ctx, f)).getTokenPools('solana', 'abc')
    expect(p).toMatchObject({ address: 'abc', dex: 'raydium', baseTokenPriceUsd: '1.5', liquidityUsd: '5000.25', volume24hUsd: '100', priceChange24h: -2.5, source: 'geckoterminal' })
  })

  it('reads token prices for several addresses at once', async () => {
    let url = ''
    const f = (async (u: string) => (url = u, json({ data: [{ attributes: { address: 'abc', price_usd: '0.5', total_reserve_in_usd: '900', volume_usd: { h24: '12' } } }] }))) as never
    const [t] = await new GeckoTerminalProvider(withFetch(ctx, f)).getTokenPrices('solana', ['abc', 'def'])
    expect(url).toContain('/networks/solana/tokens/multi/abc,def')
    expect(t).toMatchObject({ priceUsd: '0.5', liquidityUsd: '900' })
  })

  it('returns candles with plain decimals', async () => {
    const f = (async () => json({ data: { attributes: { ohlcv_list: [[1700000000, 1, 2, 0.5, 1.5, 1e-7]] } } })) as never
    const [c] = await new GeckoTerminalProvider(withFetch(ctx, f)).getPoolOHLCV('solana', 'abc', { timeframe: 'hour', aggregate: 1, limit: 10 })
    expect(c).toEqual({ t: 1700000000, o: '1', h: '2', l: '0.5', c: '1.5', v: '0.0000001' })
  })

  it('refuses a network or pool name that could change the request path', async () => {
    const p = new GeckoTerminalProvider(withFetch(ctx, (async () => json({ data: [] })) as never))
    await expect(p.getTokenPools('../admin', 'abc')).rejects.toThrow('bad identifier')
    await expect(p.getTokenPrices('solana', ['a/b'])).rejects.toThrow('bad identifier')
  })
})

describe('the asset registry', () => {
  it('is keyed by network and address, so one ticker on many networks stays many assets', () => {
    const usdc = seedAssets().filter((a) => a.symbol === 'USDC')
    expect(usdc.length).toBeGreaterThan(8)
    expect(new Set(usdc.map((a) => assetId(a.network, a.address))).size).toBe(usdc.length)
    expect(usdc.find((a) => a.network === 'base')!.address).toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')
    expect(usdc.find((a) => a.network === 'bnb')!.decimals).toBe(18)
  })
  it('has no duplicate ids, and gives every network a GeckoTerminal id or an explicit null', () => {
    const ids = seedAssets().map((a) => assetId(a.network, a.address))
    expect(new Set(ids).size).toBe(ids.length)
    for (const a of seedAssets()) expect(a.network in NETWORKS).toBe(true)
    expect(NETWORKS.stellar!.gecko).toBe('stellar')
    expect(NETWORKS.sui!.gecko).toBe('sui-network')
    expect(NETWORKS.starknet!.gecko).toBe('starknet-alpha')
    expect(NETWORKS.bitcoin!.gecko).toBeNull()
  })
  it('never maps a coin by symbol: only verified assets carry a CoinGecko id', () => {
    for (const a of seedAssets()) if (a.coingeckoId) expect(a.verification).toBe('verified')
  })
  it('is written to the database once, and writing again changes nothing', async () => {
    const svc = new MarketDataService(ctx)
    await ctx.db.query('delete from market_assets')
    await svc.repo.sync()
    const n = await svc.repo.count()
    await svc.repo.sync()
    expect(await svc.repo.count()).toBe(n)
    expect((await svc.repo.get('base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'))?.providers).toEqual({ coingecko: true, geckoterminal: true })
    expect((await svc.repo.get('base:native'))?.providers).toEqual({ coingecko: true, geckoterminal: false })
  })
})

describe('the market data service', () => {
  const fakeCg = (rows: Record<string, unknown>, calls: { n: number } = { n: 0 }): MarketProvider =>
    ({
      name: 'coingecko',
      getAssetPrices: async (ids: string[]) => {
        calls.n++
        return ids.map((id) => ({ coinId: id, symbol: id, name: id, image: null, rank: 1, priceUsd: (rows[id] as string) ?? null, change1h: null, change24h: null, change7d: null, change30d: null, marketCapUsd: null, volume24hUsd: null, high24hUsd: null, low24hUsd: null, at: new Date().toISOString(), source: 'coingecko' as const }))
      },
      getMarketListings: async () => [],
      getTrendingAssets: async () => [],
      getAssetDetails: async () => {
        throw new Error('down')
      },
      getHistoricalPrices: async () => {
        throw new Error('down')
      },
    }) as unknown as MarketProvider

  it('caches prices for a short time and batches the rest', async () => {
    const calls = { n: 0 }
    const svc = new MarketDataService(ctx, { market: fakeCg({ bitcoin: '43000', ethereum: '2200' }, calls) })
    await svc.prices(['bitcoin', 'ethereum'])
    await svc.prices(['bitcoin', 'ethereum'])
    expect(calls.n).toBe(1)
  })

  it('returns the last good price marked stale when the provider fails, and never a zero', async () => {
    const svc = new MarketDataService(ctx, { market: fakeCg({ bitcoin: '43000' }) })
    await svc.prices(['bitcoin'])
    await ctx.redis.del('md:price:bitcoin')
    const down = new MarketDataService(ctx, { market: { ...fakeCg({}), getAssetPrices: async () => { throw new Error('down') } } as never })
    const a = await down.prices(['bitcoin', 'unknown-coin'])
    expect(a.stale).toBe(true)
    expect(a.data.bitcoin!.priceUsd).toBe('43000')
    expect(a.data['unknown-coin']).toBeUndefined()
  })

  it('a listing cache that has expired is fetched again', async () => {
    let n = 0
    const market = { ...fakeCg({}), getMarketListings: async () => (n++, []) } as never
    const svc = new MarketDataService(ctx, { market })
    await svc.listings({ page: 1, perPage: 10, order: 'market_cap_desc' })
    await svc.listings({ page: 1, perPage: 10, order: 'market_cap_desc' })
    expect(n).toBe(1)
    await ctx.redis.del('md:list:market_cap_desc:10:1')
    await svc.listings({ page: 1, perPage: 10, order: 'market_cap_desc' })
    expect(n).toBe(2)
  })

  it('says no market data for an unmapped asset instead of guessing', async () => {
    const svc = new MarketDataService(ctx, { market: fakeCg({}) })
    await svc.repo.sync()
    await ctx.db.query(`insert into market_assets (id, network, address, name, symbol, decimals, verification) values ('base:0xdeadbeef00000000000000000000000000000000','base','0xdeadbeef00000000000000000000000000000000','Fake USDC','USDC',6,'unverified') on conflict do nothing`)
    await expect(svc.assetMarket('base:0xdeadbeef00000000000000000000000000000000')).rejects.toMatchObject({ code: 'no_market_data' })
    await expect(svc.assetMarket('base:0x0000000000000000000000000000000000000001')).rejects.toMatchObject({ status: 404 })
  })

  it('sorts gainers and losers from the top coins only', async () => {
    const rows = [{ coinId: 'a', change24h: 5 }, { coinId: 'b', change24h: -9 }, { coinId: 'c', change24h: 12 }, { coinId: 'd', change24h: null }]
    const market = { ...fakeCg({}), getMarketListings: async () => rows } as never
    const svc = new MarketDataService(ctx, { market })
    expect((await svc.movers('gainers', 2)).data.map((r) => r.coinId)).toEqual(['c', 'a'])
    expect((await svc.movers('losers', 2)).data.map((r) => r.coinId)).toEqual(['b', 'a'])
  })

  it('only answers on-chain questions for networks GeckoTerminal lists', async () => {
    const onchain = {
      name: 'geckoterminal',
      getSupportedNetworks: async () => [{ id: 'solana', name: 'Solana', coingeckoPlatform: 'solana' }, { id: 'sui-network', name: 'Sui', coingeckoPlatform: 'sui' }],
      getTokenPrices: async (_n: string, a: string[]) => [{ network: 'solana', address: a[0], priceUsd: '1', volume24hUsd: null, liquidityUsd: null, at: new Date().toISOString(), source: 'geckoterminal' }],
      getTokenPools: async () => [],
      getNewPools: async () => [],
      getPoolOHLCV: async () => [],
    } as never
    const svc = new MarketDataService(ctx, { market: fakeCg({}), onchain })
    const nets = (await svc.networks()).data
    expect(nets.find((n) => n.id === 'solana')!.onchainData).toBe(true)
    expect(nets.find((n) => n.id === 'stellar')!.onchainData).toBe(false)
    await expect(svc.tokenPools('stellar', 'USDC')).rejects.toMatchObject({ code: 'no_onchain_data' })
    await expect(svc.tokenPools('bitcoin', 'x')).rejects.toMatchObject({ code: 'no_onchain_data' })
    await expect(svc.tokenPrice('solana', 'not an address')).rejects.toMatchObject({ code: 'bad_address' })
    expect((await svc.tokenPrice('solana', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).token.priceUsd).toBe('1')
  })
})

describe('portfolio valuation', () => {
  const market = (prices: Record<string, string | null>): MarketProvider =>
    ({ name: 'coingecko', getAssetPrices: async (ids: string[]) => ids.filter((i) => i in prices).map((id) => ({ coinId: id, symbol: id, name: id, image: null, rank: null, priceUsd: prices[id], change1h: null, change24h: null, change7d: null, change30d: null, marketCapUsd: null, volume24hUsd: null, high24hUsd: null, low24hUsd: null, at: '2026-12-16T12:00:00.000Z', source: 'coingecko' as const })) }) as unknown as MarketProvider

  it('values holdings exactly, counts an unpriced one as unpriced and not as zero, and splits by network', async () => {
    const svc = new MarketDataService(ctx, { market: market({ stellar: '0.1', 'usd-coin': '1' }) })
    const v = await svc.value('evm', '0xabc', [
      { symbol: 'XLM', amount: 3, coingeckoId: 'stellar', network: 'stellar' },
      { symbol: 'USDC', amount: 10.1, coingeckoId: 'usd-coin', network: 'base' },
      { symbol: 'USDC', amount: 5.2, coingeckoId: 'usd-coin', network: 'ethereum' },
      { symbol: 'MYSTERY', amount: 1000, coingeckoId: '', network: 'base' },
      { symbol: 'DUST', amount: 0, coingeckoId: 'stellar', network: 'base' },
    ])
    expect(v.totalUsd).toBe('15.6')
    expect(v.pricedCount).toBe(3)
    expect(v.unpricedCount).toBe(1)
    expect(v.holdings.find((h) => h.symbol === 'MYSTERY')).toMatchObject({ valueUsd: null, priceUsd: null, allocationPct: null })
    expect(v.holdings.find((h) => h.symbol === 'XLM')).toMatchObject({ valueUsd: '0.3', allocationPct: '1.92', priceAt: '2026-12-16T12:00:00.000Z' })
    expect(v.byNetwork.find((n) => n.network === 'base')).toMatchObject({ valueUsd: '10.1', pct: '64.74' })
    expect(v.stale).toBe(false)
  })

  it('values with the last known prices and says so when CoinGecko is down', async () => {
    await new MarketDataService(ctx, { market: market({ bitcoin: '40000' }) }).prices(['bitcoin'])
    await ctx.redis.del('md:price:bitcoin')
    const down = { name: 'coingecko', getAssetPrices: async () => { throw new Error('down') } } as unknown as MarketProvider
    const v = await new MarketDataService(ctx, { market: down }).value('bitcoin', 'bc1q', [{ symbol: 'BTC', amount: 0.5, coingeckoId: 'bitcoin', network: 'bitcoin' }])
    expect(v.stale).toBe(true)
    expect(v.totalUsd).toBe('20000')
  })

  it('shows no total at all from prices it does not have', async () => {
    const down = { name: 'coingecko', getAssetPrices: async () => { throw new Error('down') } } as unknown as MarketProvider
    const v = await new MarketDataService(ctx, { market: down }).value('bitcoin', 'bc1q', [{ symbol: 'BTC', amount: 0.5, coingeckoId: 'bitcoin', network: 'bitcoin' }])
    expect(v).toMatchObject({ totalUsd: '0', pricedCount: 0, unpricedCount: 1 })
    expect(v.holdings[0]!.valueUsd).toBeNull()
  })
})

describe('the HTTP API', () => {
  it('validates input and does not reveal a provider key or a stack', async () => {
    const app = createApp(ctx)
    expect((await app.request('/v1/market/listings?perPage=5000')).status).toBe(400)
    expect((await app.request('/v1/assets/history')).status).toBeGreaterThanOrEqual(400)
    const r = await app.request('/v1/assets/not-an-id/history?period=7d')
    expect(r.status).toBe(400)
    expect(await r.text()).not.toMatch(/at \w+ \(|COINGECKO|x-cg-pro/)
  })
  it('lists the registry', async () => {
    const app = createApp(ctx)
    const r = await app.request('/v1/assets?network=base')
    expect(r.status).toBe(200)
    const j = (await r.json()) as { data: { id: string; symbol: string }[] }
    expect(j.data.map((a) => a.symbol)).toEqual(expect.arrayContaining(['ETH', 'USDC']))
  })
})
