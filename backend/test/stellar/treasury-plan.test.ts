import { describe, expect, it } from 'vitest'
import { depositGap, plan, targets, type ChainState } from '../../src/service/treasury/plan'

const c = (chain: string, gasUsd: number, ops: number, feesUsd = 0, extra: Partial<ChainState> = {}): ChainState => ({ chain, gasUsd, movableGasUsd: gasUsd, feesUsd, ops, firstSendUsd: 0, idle: true, ...extra })
const opts = { minUsd: 1, lowUsers: 10, minMoveUsd: 0, maxMoveUsd: 100, budgetUsd: 300 }

describe('gas treasury plan', () => {
  it('gives the busiest chain the biggest share, above a floor for every chain', () => {
    const t = targets([c('base', 10, 90), c('monad', 0, 10), c('sui', 0, 0)], opts)
    expect(t.base).toBeCloseTo(1 + 7 * 0.9)
    expect(t.monad).toBeCloseTo(1 + 7 * 0.1)
    expect(t.sui).toBe(1)
  })

  it('raises the floor to pay for 10 new users where first sends cost more than the minimum', () => {
    const t = targets([c('ethereum', 10, 0, 0, { firstSendUsd: 0.5 }), c('base', 0, 0)], opts)
    expect(t).toEqual({ ethereum: 5 + 2, base: 1 + 2 })
  })

  it('shares equally while nothing ran, and when the pool is below the floors', () => {
    expect(targets([c('a', 6, 0), c('b', 0, 0)], opts)).toEqual({ a: 3, b: 3 })
    expect(targets([c('a', 1, 50), c('b', 0, 0)], opts)).toEqual({ a: 0.5, b: 0.5 })
  })

  it('fills a gap from its own fees first, then other fees, then spare gas', () => {
    const { moves } = plan([c('base', 0, 50, 2), c('sui', 0, 0, 1), c('stellar', 10, 50)], opts)
    // Pool 13, floors 3, rest 10 split 50/50 between base and stellar: base 6, stellar 6, sui 1.
    // Base and Sui are both under their $1 floor: each takes its own fees first.
    expect(moves).toEqual([
      { from: 'base', to: 'base', asset: 'fees', usd: 2 },
      { from: 'sui', to: 'sui', asset: 'fees', usd: 1 },
      { from: 'stellar', to: 'base', asset: 'gas', usd: 4 },
    ])
  })

  it('never plans more than a wallet holds, to the cent', () => {
    const { moves } = plan([c('sui', 0.29, 0, 1.225705), c('base', 0, 0), c('monad', 0, 0), c('stellar', 1.3846, 33)], opts)
    const sent = moves.filter((m) => m.from === 'sui' && m.asset === 'fees').reduce((x, m) => x + m.usd, 0)
    expect(sent).toBeGreaterThan(1)
    expect(sent).toBeLessThanOrEqual(1.225705)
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

  it('fills a chain that cannot pay for 10 new users first, from fees, even when it is quiet', () => {
    // Ethereum: a first send costs $0.07; it holds $0.20 and ran nothing.
    // Base is busy and under its volume target too, but Ethereum is running low, so the fees go there first.
    const { targets: t, moves } = plan([c('ethereum', 0.2, 0, 0, { firstSendUsd: 0.07 }), c('base', 1, 100, 0.6), c('monad', 2, 0)], opts)
    // Its floor is max($1, 10 × $0.07) = $1: it is $0.80 short, so all of Base's fees go there, then Monad's spare gas.
    expect(t.ethereum).toBeCloseTo(1)
    expect(moves[0]).toEqual({ from: 'base', to: 'ethereum', asset: 'fees', usd: 0.6 })
    expect(moves[1]).toEqual({ from: 'monad', to: 'ethereum', asset: 'gas', usd: 0.2 })
  })

  it('swaps leftover fees into gas where they are (one move per route)', () => {
    // Sui has a move in flight, so base's fees can't go there: they all become base gas.
    const { moves } = plan([c('base', 5, 50, 1), c('sui', 5, 50, 0, { idle: false })], opts)
    expect(moves).toEqual([{ from: 'base', to: 'base', asset: 'fees', usd: 1 }])
  })
})

describe('relayers', () => {
  const real = { ...opts, minMoveUsd: 0.25 }
  const relayer = (usd: number) => ({ relayer: { usd, lowUsd: 0.08, fullUsd: 0.16 } })

  it('refills an empty relayer though its chain looks funded, from gas another chain may move (production, 2026-12-25)', () => {
    const chains = [
      c('base', 1, 0, 0.01, { movableGasUsd: 0, ...relayer(0.037) }),
      c('monad', 1, 0, 0, { movableGasUsd: 0, ...relayer(0.2) }),
      c('sui', 0.96, 1, 0.015, { movableGasUsd: 0.67 }),
      c('stellar', 1.66, 0, 0, { movableGasUsd: 0 }),
    ]
    expect(plan(chains, real).moves).toEqual([{ from: 'sui', to: 'base', asset: 'gas', usd: 0.25 }])
    // Once it has landed, nothing moves back.
    const after = [{ ...chains[0], gasUsd: 1.25, movableGasUsd: 0.127, ...relayer(0.287) }, chains[1], { ...chains[2], gasUsd: 0.71, movableGasUsd: 0.42 }, chains[3]]
    expect(plan(after, real).moves).toEqual([])
  })

  it('comes before a chain that is low, and uses fees before gas', () => {
    const { moves } = plan([c('base', 3, 0, 0, { movableGasUsd: 0, ...relayer(0) }), c('sui', 0, 0), c('stellar', 5, 0, 0.3, { movableGasUsd: 0 })], real)
    expect(moves[0]).toEqual({ from: 'stellar', to: 'base', asset: 'fees', usd: 0.25 })
  })

  it('leaves one above its low mark alone, and waits for a move already on its way', () => {
    expect(plan([c('base', 2, 0, 0, { movableGasUsd: 0, ...relayer(0.09) }), c('sui', 2, 0)], real).moves).toEqual([])
    expect(plan([c('base', 2, 0, 0, { movableGasUsd: 0, idle: false, ...relayer(0) }), c('sui', 2, 0)], real).moves).toEqual([])
  })

  it('never moves a cent or two', () => {
    expect(plan([c('base', 1.1, 0, 0.01), c('sui', 0.9, 5, 0.02)], real).moves).toEqual([])
  })

  it('fills the deposit in one go, not in drops', () => {
    expect(depositGap(1.16, 0.16, 0.79)).toBe(0)
    expect(depositGap(1.16, 0.16, 0.5)).toBeCloseTo(0.3)
    expect(depositGap(0.1, 0.16, 0)).toBe(0)
  })
})
