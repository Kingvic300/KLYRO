import { describe, expect, it } from 'vitest'
import { type SellFacts, estimateSale, judge } from '../src/gateway/solana-sell-check'

const good: SellFacts = { priceUsd: 1, paperUsd: 100, liquidityUsd: 5_000_000, volume24hUsd: 100_000, ageDays: 400, top10Pct: 20, holders: 9000, mintable: false, freezable: false, honeypot: false }

describe('can I cash this out', () => {
  it('pays less than the listed value when little money is pooled', () => {
    expect(estimateSale(1000, 2000)).toBe(500)
    expect(estimateSale(1000, 0)).toBe(0)
    expect(estimateSale(100, 1e9)).toBeCloseTo(100, 2)
  })
  it('says sellable, risky or worthless, with the reason', () => {
    expect(judge(good)).toMatchObject({ verdict: 'sellable', warnings: [] })
    expect(judge({ ...good, freezable: true }).verdict).toBe('risky')
    expect(judge({ ...good, honeypot: true })).toMatchObject({ verdict: 'worthless', estimateUsd: 0 })
    expect(judge({ ...good, paperUsd: 1_000_000, liquidityUsd: 20_000 }).verdict).toBe('worthless')
  })
})
