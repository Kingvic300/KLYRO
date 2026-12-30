/** Which dollar balance pays a send (frontend/src/lib/pickSource.ts). */
import { describe, expect, it } from 'vitest'
import { able, afterRoad, beforeRoad, cheapest, reach, sizeFor, type Source } from '../../../frontend/src/lib/pickSource'

const s = (key: string, way: Source['way'], most: number, more: Partial<Source> = {}): Source => ({ key, asset: 'USDC', balance: most, most, way, ...more })
const keys = (l: Source[]) => l.map((x) => x.key)

describe('what can pay', () => {
  it('uses dollars already on that network, and asks for no price', () => {
    expect(keys(able([s('stellar', 'stellar', 100), s('base', 'here', 30)], 20))).toEqual(['base'])
  })
  it('crosses from another network when the one there is short', () => {
    expect(keys(able([s('stellar', 'stellar', 100), s('base', 'here', 30), s('monad', 'far', 60)], 50))).toEqual(['stellar', 'monad'])
  })
  it('never offers a balance that cannot cover the whole amount', () => {
    expect(able([s('stellar', 'stellar', 40), s('base', 'here', 40)], 60)).toEqual([])
    expect(able([s('stellar', 'stellar', 0)], 0)).toEqual([])
  })
  it('skips a route whose minimum is higher than the amount', () => {
    expect(keys(able([s('stellar', 'stellar', 100, { min: 1 }), s('monad', 'far', 5)], 0.5))).toEqual(['monad'])
    expect(keys(able([s('stellar', 'stellar', 100, { min: 1 })], 0))).toEqual(['stellar'])
  })
  it('gives them the other dollar only when nothing else can pay', () => {
    const usdt = s('base-usdt', 'swapped', 90, { asset: 'USDT' })
    expect(keys(able([usdt, s('stellar', 'stellar', 50)], 20))).toEqual(['stellar'])
    expect(keys(able([usdt, s('stellar', 'stellar', 50)], 70))).toEqual(['base-usdt'])
  })
  it('prices three at most, largest first', () => {
    expect(keys(able(['a', 'b', 'c', 'd'].map((k, i) => s(k, 'far', 10 + i)), 5))).toEqual(['d', 'c', 'b'])
  })
})

describe('the choice', () => {
  const two = [s('stellar', 'stellar', 100), s('monad', 'far', 100)]
  it('is the one that delivers most for each dollar', () => {
    expect(cheapest(two, { stellar: 0.98, monad: 0.995 })!.key).toBe('monad')
    expect(cheapest(two, { stellar: 0.995, monad: 0.995 })!.key).toBe('stellar')
  })
  it('leaves out one that gave no price, and keeps the first when none did', () => {
    expect(cheapest(two, { stellar: null, monad: 0.9 })!.key).toBe('monad')
    expect(cheapest(two, { stellar: null, monad: null })!.key).toBe('stellar')
    expect(cheapest([], {})).toBeUndefined()
  })
  it('adds every balance up, but one payment is capped by the largest', () => {
    expect(reach([s('a', 'stellar', 9.95, { balance: 10 }), s('b', 'far', 4.75, { balance: 5 })])).toEqual({ total: 15, most: 9.95 })
    expect(reach([])).toEqual({ total: 0, most: 0 })
  })
})

describe('a cash-out from another network', () => {
  // A route like the real one: 0.4% and a flat 0.09, then Klyro's 0.5%, at 1,500 naira.
  const least = (coin: number) => Math.floor(((coin * 0.996 - 0.09) / 1.005) * 1500)
  it('sends enough for the bank to get at least what was typed, and little more', () => {
    for (const ngn of [100, 1_234, 10_000, 250_000, 499_999]) {
      const need = (ngn / 1500) * 1.005
      const guess = beforeRoad(need, 1e6)
      const send = sizeFor(ngn, guess, least(guess), 1500, 1e6)
      expect(least(send)).toBeGreaterThanOrEqual(ngn)
      expect(least(send)).toBeLessThan(ngn * 1.002 + 40)
    }
  })
  it('never sends more than there is', () => {
    expect(beforeRoad(50, 20)).toBe(20)
    expect(sizeFor(30_000, 20, least(20), 1500, 20)).toBe(20)
  })
  it('counts on a balance only for what is left after the swap', () => {
    expect(beforeRoad(afterRoad(40), 1e6)).toBeCloseTo(40, 1)
    expect(afterRoad(0.1)).toBe(0)
  })
})
