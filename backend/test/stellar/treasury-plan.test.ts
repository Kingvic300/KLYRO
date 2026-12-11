import { describe, expect, it } from 'vitest'
import { plan, targets, type ChainState } from '../../src/service/treasury/plan'

const c = (chain: string, gasUsd: number, ops: number, feesUsd = 0, extra: Partial<ChainState> = {}): ChainState => ({ chain, gasUsd, movableGasUsd: gasUsd, feesUsd, ops, idle: true, ...extra })
const opts = { minUsd: 1, minMoveUsd: 0, maxMoveUsd: 100, budgetUsd: 300 }

describe('gas treasury plan', () => {
  it('gives the busiest chain the biggest share, above a floor for every chain', () => {
    const t = targets([c('base', 10, 90), c('monad', 0, 10), c('sui', 0, 0)], 1)
    expect(t.base).toBeCloseTo(1 + 7 * 0.9)
    expect(t.monad).toBeCloseTo(1 + 7 * 0.1)
    expect(t.sui).toBe(1)
  })

  it('shares equally while nothing ran, and when the pool is below the floors', () => {
    expect(targets([c('a', 6, 0), c('b', 0, 0)], 1)).toEqual({ a: 3, b: 3 })
    expect(targets([c('a', 1, 50), c('b', 0, 0)], 1)).toEqual({ a: 0.5, b: 0.5 })
  })

  it('fills a gap from its own fees first, then other fees, then spare gas', () => {
    const { moves } = plan([c('base', 0, 50, 2), c('sui', 0, 0, 1), c('stellar', 10, 50)], opts)
    // Pool 13, floors 3, rest 10 split 50/50 between base and stellar: base 6, stellar 6, sui 1.
    expect(moves[0]).toEqual({ from: 'base', to: 'base', asset: 'fees', usd: 2 })
    expect(moves).toContainEqual({ from: 'sui', to: 'base', asset: 'fees', usd: 1 })
    expect(moves).toContainEqual({ from: 'stellar', to: 'base', asset: 'gas', usd: 3 })
    expect(moves).toContainEqual({ from: 'stellar', to: 'sui', asset: 'gas', usd: 1 })
  })

  it('never moves gas that cannot move, nor takes a chain below its target', () => {
    const { moves } = plan([c('base', 10, 0, 0, { movableGasUsd: 0 }), c('monad', 0, 0)], opts)
    expect(moves).toEqual([])
  })

  it('respects the per-move cap, the daily budget, the smallest move and chains with moves in flight', () => {
    const many = [c('stellar', 400, 0), c('base', 0, 100)]
    expect(plan(many, { ...opts, maxMoveUsd: 50 }).moves).toEqual([{ from: 'stellar', to: 'base', asset: 'gas', usd: 50 }])
    expect(plan(many, { ...opts, budgetUsd: 20 }).moves).toEqual([{ from: 'stellar', to: 'base', asset: 'gas', usd: 20 }])
    expect(plan([c('stellar', 10, 50), c('base', 9.5, 50)], { ...opts, minMoveUsd: 1 }).moves).toEqual([]) // gap 0.25 < 1
    expect(plan([c('stellar', 400, 0, 0, { idle: false }), c('base', 0, 100)], opts).moves).toEqual([])
  })

  it('swaps leftover fees into gas where they are (one move per route)', () => {
    // Sui has a move in flight, so base's fees can't go there: they all become base gas.
    const { moves } = plan([c('base', 5, 50, 1), c('sui', 5, 50, 0, { idle: false })], opts)
    expect(moves).toEqual([{ from: 'base', to: 'base', asset: 'fees', usd: 1 }])
  })
})
