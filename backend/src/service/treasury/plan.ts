/**
 * The gas treasury's plan, as pure arithmetic (no I/O), so it can be tested on its own.
 *
 * Every chain's gas (what pays fees there) and fees (what users paid Klyro there, not yet gas) count
 * as one pool. Each chain's target is a floor (`minUsd`) plus a share of the rest in proportion to its
 * sponsored transactions over the window (equal shares while nothing ran). Chains under target are
 * filled, largest gap first: from their own fees first (a swap on the same chain), then other chains'
 * fees, then other chains' gas above their target.
 */

export interface ChainState {
  chain: string
  /** Gas held, in USD: what can pay fees there now. */
  gasUsd: number
  /** Of that gas, what may be moved out (a paymaster deposit, for one, cannot). */
  movableGasUsd: number
  /** Fees collected there (USDC), in USD: movable, but not gas until swapped. */
  feesUsd: number
  /** Sponsored transactions over the window. */
  ops: number
  /** False while a move from or to this chain is still on its way: it is left out of this round. */
  idle: boolean
}

export interface Move {
  from: string
  to: string
  /** What leaves `from`: its fees (USDC) or its gas coin. */
  asset: 'fees' | 'gas'
  usd: number
}

export interface PlanOptions {
  minUsd: number
  minMoveUsd: number
  maxMoveUsd: number
  /** Left of today's cap. */
  budgetUsd: number
}

/** Each chain's target, in USD. */
export function targets(chains: ChainState[], minUsd: number): Record<string, number> {
  const pool = chains.reduce((s, c) => s + c.gasUsd + c.feesUsd, 0)
  const n = chains.length
  if (!n) return {}
  // Too little for every floor: equal shares.
  if (pool <= minUsd * n) return Object.fromEntries(chains.map((c) => [c.chain, pool / n]))
  const ops = chains.reduce((s, c) => s + Math.max(0, c.ops), 0)
  const rest = pool - minUsd * n
  return Object.fromEntries(chains.map((c) => [c.chain, minUsd + rest * (ops > 0 ? Math.max(0, c.ops) / ops : 1 / n)]))
}

export function plan(chains: ChainState[], o: PlanOptions): { targets: Record<string, number>; moves: Move[] } {
  const t = targets(chains, o.minUsd)
  const live = chains.filter((c) => c.idle)
  // What each chain can give: all its fees, and its movable gas above its target.
  const fees = new Map(live.map((c) => [c.chain, c.feesUsd]))
  const spare = new Map(live.map((c) => [c.chain, Math.max(0, Math.min(c.movableGasUsd, c.gasUsd - t[c.chain]))]))
  const gaps = live.map((c) => ({ chain: c.chain, gap: t[c.chain] - c.gasUsd })).filter((g) => g.gap > 0).sort((a, b) => b.gap - a.gap)
  const moves: Move[] = []
  let budget = o.budgetUsd
  const take = (from: string, to: string, asset: Move['asset'], have: Map<string, number>, want: number) => {
    const usd = Math.min(have.get(from) ?? 0, want, o.maxMoveUsd, budget)
    if (usd <= 0 || usd < o.minMoveUsd) return 0
    have.set(from, (have.get(from) ?? 0) - usd)
    budget -= usd
    moves.push({ from, to, asset, usd: round(usd) })
    return usd
  }
  for (const g of gaps) {
    let want = g.gap
    // 1. Its own fees, swapped into gas on the same chain.
    want -= take(g.chain, g.chain, 'fees', fees, want)
    // 2. Other chains' fees, most first.
    for (const [from] of [...fees].filter(([k]) => k !== g.chain).sort((a, b) => b[1] - a[1])) if (want > 0) want -= take(from, g.chain, 'fees', fees, want)
    // 3. Other chains' gas above their targets, most first.
    for (const [from] of [...spare].filter(([k]) => k !== g.chain).sort((a, b) => b[1] - a[1])) if (want > 0) want -= take(from, g.chain, 'gas', spare, want)
  }
  // Fees nobody needed now: swapped into gas where they are, so they are ready next time.
  for (const [chain, usd] of fees) if (usd > 0) take(chain, chain, 'fees', fees, usd)
  // One move per route.
  const merged = new Map<string, Move>()
  for (const m of moves) {
    const k = `${m.from}>${m.to}:${m.asset}`
    const had = merged.get(k)
    merged.set(k, had ? { ...had, usd: round(had.usd + m.usd) } : m)
  }
  return { targets: t, moves: [...merged.values()] }
}

const round = (x: number) => Math.round(x * 100) / 100
