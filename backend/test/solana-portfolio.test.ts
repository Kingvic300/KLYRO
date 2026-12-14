import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/configuration/context'
import { WSOL, solanaPortfolio } from '../src/gateway/solana-portfolio'

const held = (mint: string, uiAmount: number, decimals = 6) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { uiAmount, decimals } } } } } })
const token = (mint: string, price: string | null, reserve: string, pool: string) => ({
  attributes: { address: mint, name: mint, symbol: mint, image_url: null, coingecko_coin_id: null, price_usd: price, total_reserve_in_usd: reserve },
  relationships: { top_pools: { data: [{ id: pool }] } },
})
const pool = (id: string, base: string, h24: string) => ({ id, attributes: { price_change_percentage: { h24 } }, relationships: { base_token: { data: { id: `solana_${base}` } } } })

const ctx = {
  cfg: { PRICE_API_URL: 'https://prices.test' },
  redis: { get: async () => null, set: async () => {} },
  fetch: async (url: string, init?: RequestInit) => {
    if (url.includes('solana.com')) {
      const { method, params } = JSON.parse(init!.body as string)
      if (method === 'getBalance') return Response.json({ result: { value: 2e9 } })
      const first = params[1].programId.startsWith('Tokenkeg')
      return Response.json({ result: { value: first ? [held('LONG', 100), held('SPAM', 1_000_000), held('NOPRICE', 5), held('NFT', 1, 0)] : [] } })
    }
    if (url.includes('/onchain/'))
      return Response.json({
        data: [token(WSOL, '100', '1000000', 'solana_p0'), token('LONG', '2', '50000', 'solana_p1'), token('SPAM', '5', '12', 'solana_p2'), token('NOPRICE', null, '0', 'solana_p3')],
        // p0 prices some other token against SOL: its change is not SOL's.
        included: [pool('solana_p0', 'OTHER', '900'), pool('solana_p1', 'LONG', '10'), pool('solana_p2', 'SPAM', '0'), pool('solana_p3', 'NOPRICE', '0')],
      })
    return Response.json({ solana: { usd: 100, usd_24h_change: -5 } })
  },
} as unknown as Ctx

describe('a Solana portfolio', () => {
  it('prices long-tail tokens, and keeps thin markets out of the total', async () => {
    const p = await solanaPortfolio(ctx, 'owner')
    expect(p.tokens.map((t) => [t.symbol, t.value, t.change24h, t.thin])).toEqual([
      ['SOL', 200, -5, false],
      ['LONG', 200, 10, false],
      ['SPAM', 5_000_000, 0, true],
    ])
    expect(p.totalUsd).toBe(400)
    expect(p.unpriced).toBe(1)
    expect(p.tokens[1].pool).toBe('p1')
  })
})
