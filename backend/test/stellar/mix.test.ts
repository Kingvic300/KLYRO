/** My Mix: the swaps that bring someone's money back to the split they chose (frontend/src/lib/mix.ts). */
import { describe, expect, it } from 'vitest'
import { askedSwap, planMix, PRESETS, validMix, type Held } from '../../../frontend/src/lib/mix'

const prices = { BTC: 100_000, ETH: 4_000, XLM: 0.2, SUI: 2, MON: 0.05, INJ: 10 }
const at = (symbol: string, where: string, amount: number): Held => ({ symbol, where, network: where, amount })
const plan = (held: Held[], mix: Record<string, number>) => planMix(held, prices, mix)!

describe('the plan', () => {
  it('buys what is missing with the Klyro balance, less than it holds', () => {
    const p = plan([at('USDC', 'stellar', 1000)], { BTC: 20, ETH: 10 })
    expect(p.steps.map((s) => [s.kind, s.symbol, s.amount, s.to])).toEqual([
      ['buy', 'BTC', '200', '/app/swap?from=USDC&to=BTC&on=btc&amount=200'],
      ['buy', 'ETH', '100', '/app/swap?from=USDC&to=ETH&on=base&amount=100'],
    ])
    expect(p.off).toBe(30)
  })
  it('sells before it buys, and the purchase waits for the money', () => {
    const p = plan([at('XLM', 'stellar', 5000)], { ETH: 50 })
    expect(p.steps.map((s) => [s.kind, s.symbol, !!s.waits])).toEqual([['sell', 'XLM', false], ['buy', 'ETH', true]])
    expect(p.steps[0]!.to).toMatch(/^\/app\/swap\?from=XLM&amount=\d+(\.\d+)?$/)
    expect(Number(p.steps[0]!.amount)).toBeLessThan(5000)
  })
  it('brings dollars from another network first', () => {
    const p = plan([at('USDC', 'base', 100)], { XLM: 50 })
    expect(p.steps.map((s) => [s.kind, !!s.waits])).toEqual([['move', false], ['buy', true]])
    expect(Number(p.steps[0]!.amount)).toBeGreaterThan(50)
    expect(Number(p.steps[0]!.amount)).toBeLessThan(100)
  })
  it('never spends more than is held, over many starting points', () => {
    for (let i = 0; i < 2000; i++) {
      const n = (k: number, max: number) => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1 * max
      const held = [at('USDC', 'stellar', n(1, 500)), at('USDC', 'base', n(2, 300)), at('USDC', 'sui', n(3, 300)), at('BTC', 'btc', n(4, 0.005)), at('ETH', 'base', n(5, 0.1)), at('SUI', 'sui', n(6, 100))]
      const share = () => Math.floor(n(7 + i % 5, 6)) * 5
      const mix = Object.fromEntries(([['BTC', share()], ['SUI', 25], ['XLM', 15]] as [string, number][]).filter(([, v]) => v > 0))
      const p = plan(held, mix)
      const has = (s: string, w: string) => held.filter((h) => h.symbol === s && h.where === w).reduce((a, h) => a + h.amount, 0)
      const onSuiPays = has('USDC', 'sui') > has('USDC', 'stellar')
      const ready = p.steps.filter((s) => s.kind === 'buy' && !s.waits && !(onSuiPays && s.symbol === 'SUI')).reduce((a, s) => a + Number(s.amount), 0)
      expect(ready).toBeLessThanOrEqual(has('USDC', 'stellar'))
      for (const s of p.steps) {
        expect(Number(s.amount)).toBeGreaterThan(0)
        if (s.kind === 'sell') expect(Number(s.amount)).toBeLessThan(held.find((h) => h.symbol === s.symbol)!.amount)
        if (s.kind === 'move') expect(Number(s.amount)).toBeLessThan(has('USDC', 'base'))
        if (s.kind === 'buy' && onSuiPays && s.symbol === 'SUI') expect(Number(s.amount)).toBeLessThan(has('USDC', 'sui'))
      }
    }
  })
  it('settles: doing every step leaves nothing to do', () => {
    // 1000 of XLM into half ETH: after the sale and the purchase, with 1% lost on each.
    expect(plan([at('USDC', 'stellar', 5), at('XLM', 'stellar', 2300), at('ETH', 'base', 0.12)], { ETH: 50, XLM: 50 }).steps).toEqual([])
  })
  it('leaves small swaps alone', () => {
    expect(plan([at('USDC', 'stellar', 20)], { BTC: 20 }).steps).toEqual([])
    expect(plan([at('USDC', 'stellar', 805), at('BTC', 'btc', 0.00195)], { BTC: 20 }).steps).toEqual([])
  })
  it('buys SUI with the dollars on Sui when there are more of them there, and nothing else', () => {
    expect(plan([at('USDC', 'sui', 100)], { SUI: 30 }).steps.map((s) => [s.symbol, !!s.waits])).toEqual([['SUI', false]])
    expect(plan([at('USDC', 'sui', 100)], { ETH: 30 }).steps).toEqual([])
  })
  it('makes no plan without a price it needs', () => {
    expect(planMix([at('BTC', 'btc', 1)], { ...prices, BTC: 0 }, {})).toBeNull()
    expect(planMix([at('USDC', 'stellar', 100)], {}, { ETH: 10 })).toBeNull()
  })
  it('nothing held is not a plan to buy', () => expect(plan([], { BTC: 20 })).toMatchObject({ total: 0, steps: [], off: 0 }))
})

describe('what is typed or kept', () => {
  it('a mix is whole percents of known coins, up to everything', () => {
    for (const p of PRESETS) expect(validMix(p.mix)).toBe(true)
    for (const m of [null, { BTC: 60, ETH: 50 }, { BTC: 1.5 }, { BTC: -5 }, { DOGE: 5 }, { USDC: 50 }]) expect(validMix(m)).toBe(false)
  })
  it('reads the links it makes, and nothing odd', () => {
    expect(askedSwap('?from=ETH&on=base&amount=0.01')).toEqual({ from: 'ETH', on: 'base', to: undefined, amount: '0.01' })
    expect(askedSwap('?to=xlm')).toMatchObject({ to: 'XLM' })
    expect(askedSwap('?from=<b>&on=../x&amount=1e9')).toEqual({ from: undefined, to: undefined, on: undefined, amount: undefined })
  })
})
