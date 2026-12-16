import { describe, expect, it } from 'vitest'
import { featureOf, templatePath } from '../src/gateway/coingecko-log'

describe('what is shown of a CoinGecko call', () => {
  it('turns addresses, token lists and coins into placeholders and drops query strings', () => {
    expect(templatePath('/onchain/networks/solana/tokens/multi/So11111111111111111111111111111111111111112,EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe('/onchain/networks/solana/tokens/multi/{mints}')
    expect(templatePath('/onchain/networks/solana/tokens/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/pools?page=1')).toBe('/onchain/networks/solana/tokens/{mint}/pools')
    expect(templatePath('/onchain/networks/solana/tokens/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/info')).toBe('/onchain/networks/solana/tokens/{mint}/info')
    expect(templatePath('/onchain/networks/solana/pools/9wFFyRfZBsuAha4YcuxcXLKwMxJR43S7fPfQLusDBzvT/ohlcv/day?limit=30')).toBe('/onchain/networks/solana/pools/{pool}/ohlcv/day')
    expect(templatePath('/coins/bitcoin/market_chart?vs_currency=usd&days=30')).toBe('/coins/{coin}/market_chart')
    expect(templatePath('/search?query=my%20secret%20token')).toBe('/search')
    expect(templatePath('/simple/price?ids=ethereum&vs_currencies=usd')).toBe('/simple/price')
  })

  it('names the feature each call belongs to', () => {
    expect(featureOf('/onchain/networks/solana/tokens/multi/{mints}')).toBe('Solana portfolio')
    expect(featureOf('/onchain/networks/solana/tokens/{mint}/info')).toBe('Sell check')
    expect(featureOf('/onchain/networks/solana/pools/{pool}/ohlcv/day')).toBe('Solana price history')
    expect(featureOf('/coins/{coin}/market_chart')).toBe('Charts and the naira rate')
    expect(featureOf('/search')).toBe('Token search')
    expect(featureOf('/simple/price')).toBe('Prices, balances and fees')
  })
})

describe('the CoinGecko page endpoint', () => {
  it('lists the features and the calls made, without anything a person typed', async () => {
    const { createApp } = await import('../src/app')
    const { closeCtx, testCtx } = await import('./helpers')
    const { logCall } = await import('../src/gateway/coingecko-log')
    const ctx = await testCtx()
    try {
      await ctx.redis.flushdb()
      await logCall(ctx, '/search?query=my%20secret%20token', 'public', 200, 42)
      await logCall(ctx, '/onchain/networks/solana/tokens/multi/MintA,MintB', 'pro', 200, 120)
      const r = await createApp(ctx).request('/v1/market/coingecko')
      expect(r.status).toBe(200)
      const j = (await r.json()) as { tier: string; features: { name: string }[]; recent: { path: string; feature: string }[]; today: { total: number; byFeature: Record<string, number> } }
      expect(j.features.map((f) => f.name)).toContain('Sell check')
      expect(j.today.total).toBe(2)
      expect(j.today.byFeature['Solana portfolio']).toBe(1)
      expect(j.recent[0]!.path).toBe('/onchain/networks/solana/tokens/multi/{mints}')
      expect(JSON.stringify(j)).not.toMatch(/secret|MintA/)
    } finally {
      await closeCtx(ctx)
    }
  })
})
