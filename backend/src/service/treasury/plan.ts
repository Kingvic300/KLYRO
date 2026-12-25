/**
 * The gas treasury's plan, as pure arithmetic (no I/O), so it can be tested on its own.
 *
 * Every chain's gas (what pays fees there) and fees (what users paid Klyro there, not yet gas) count
 * as one pool. Each chain's floor is enough for `lowUsers` new users' first sends (the costliest kind:
 * it creates their wallet), and never under `minUsd`. Its target is that floor plus a share of the
 * rest in proportion to its sponsored transactions over the window (equal shares while nothing ran).
 *
 * An EVM chain's gas sits in two places: the paymaster's deposit, which pays in the end, and the relayer, which pays each
 * send up front and is paid back. A full deposit does not help an empty relayer, so the relayer is looked at on its own:
 * under its low mark it is filled before anything else, from fees and then from any gas that may leave another chain.
 *
 * A chain under its floor is running low and is filled first, most short first, before any share by
 * volume. Every gap is filled from fees first (its own, swapped on the same chain, then other chains'),
 * then from other chains' gas above their target.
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
  /** What one new user's first send costs there (it creates their wallet), in USD. */
  firstSendUsd: number
  /** False while a move from or to this chain is still on its way: it is left out of this round. */
  idle: boolean
  /** EVM chains: what the relayer holds, the mark it is refilled under, and what it is filled to. In USD. */
  relayer?: { usd: number; lowUsd: number; fullUsd: number }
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
  /** A chain that can't pay for this many new users' first sends is running low. */
  lowUsers: number
  minMoveUsd: number
  maxMoveUsd: number
  /** Left of today's cap. */
  budgetUsd: number
}

/** Each chain's floor, in USD: `lowUsers` first sends, never under `minUsd`, on top of a full relayer. */
export const floor = (c: ChainState, o: Pick<PlanOptions, 'minUsd' | 'lowUsers'>) => Math.max(o.minUsd, c.firstSendUsd * o.lowUsers) + (c.relayer?.fullUsd ?? 0)

/** Each chain's target, in USD. */
export function targets(chains: ChainState[], o: Pick<PlanOptions, 'minUsd' | 'lowUsers'>): Record<string, number> {
  const pool = chains.reduce((s, c) => s + c.gasUsd + c.feesUsd, 0)
  if (!chains.length) return {}
  const floors = chains.map((c) => floor(c, o))
  const all = floors.reduce((s, f) => s + f, 0)
  // Too little for every floor: shared in proportion to the floors.
  if (pool <= all) return Object.fromEntries(chains.map((c, i) => [c.chain, (pool * floors[i]) / all]))
  const ops = chains.reduce((s, c) => s + Math.max(0, c.ops), 0)
  const rest = pool - all
  return Object.fromEntries(chains.map((c, i) => [c.chain, floors[i] + rest * (ops > 0 ? Math.max(0, c.ops) / ops : 1 / chains.length)]))
}

export function plan(chains: ChainState[], o: PlanOptions): { targets: Record<string, number>; moves: Move[] } {
  const t = targets(chains, o)
  const live = chains.filter((c) => c.idle)
  // What each chain can give: all its fees, and its movable gas above its target.
  const fees = new Map(live.map((c) => [c.chain, c.feesUsd]))
  const spare = new Map(live.map((c) => [c.chain, Math.max(0, Math.min(c.movableGasUsd, c.gasUsd - t[c.chain]))]))
  // Running low first (up to the floor, most short first), then every gap to its target, largest first.
  const low = live
    .map((c) => ({ chain: c.chain, gap: Math.min(floor(c, o), t[c.chain]) - c.gasUsd, short: 1 - c.gasUsd / floor(c, o) }))
    .filter((g) => g.gap > 0)
    .sort((a, b) => b.short - a.short)
  const filled = new Map<string, number>()
  const gaps = [...low, ...live.map((c) => ({ chain: c.chain, gap: t[c.chain] - c.gasUsd, short: 0 })).filter((g) => g.gap > 0).sort((a, b) => b.gap - a.gap)]
  const moves: Move[] = []
  let budget = o.budgetUsd
  const routes = new Map<string, number>()
  const take = (from: string, to: string, asset: Move['asset'], have: Map<string, number>, want: number) => {
    // Moves on one route are merged into one, so the cap holds per route.
    const route = `${from}>${to}:${asset}`
    const usd = Math.min(have.get(from) ?? 0, want, o.maxMoveUsd - (routes.get(route) ?? 0), budget)
    if (round(usd) <= 0 || usd < o.minMoveUsd) return 0
    routes.set(route, (routes.get(route) ?? 0) + usd)
    have.set(from, (have.get(from) ?? 0) - usd)
    budget -= usd
    moves.push({ from, to, asset, usd: round(usd) })
    return usd
  }
  // Relayers first, the emptiest first. Another chain gives any gas it may move, even under its own target: its sends
  // still work, while a chain with an empty relayer sends nothing.
  const movable = new Map(live.map((c) => [c.chain, c.movableGasUsd]))
  const dry = live.flatMap((c) => (c.relayer && c.relayer.usd < c.relayer.lowUsd ? [{ chain: c.chain, ...c.relayer }] : [])).sort((a, b) => a.usd / a.lowUsd - b.usd / b.lowUsd)
  for (const r of dry) {
    const want = Math.max(r.fullUsd - r.usd, o.minMoveUsd)
    let got = take(r.chain, r.chain, 'fees', fees, want)
    for (const [from] of [...fees].filter(([k]) => k !== r.chain).sort((a, b) => b[1] - a[1])) if (got < want) got += take(from, r.chain, 'fees', fees, want - got)
    for (const [from] of [...movable].filter(([k]) => k !== r.chain).sort((a, b) => b[1] - a[1])) {
      if (got >= want) break
      const usd = take(from, r.chain, 'gas', movable, want - got)
      spare.set(from, Math.max(0, (spare.get(from) ?? 0) - usd))
      got += usd
    }
    filled.set(r.chain, got)
  }
  for (const g of gaps) {
    // Each pass only adds what the ones before it didn't.
    let want = g.gap - (filled.get(g.chain) ?? 0)
    if (want <= 0) continue
    const start = want
    // 1. Its own fees, swapped into gas on the same chain.
    want -= take(g.chain, g.chain, 'fees', fees, want)
    // 2. Other chains' fees, most first.
    for (const [from] of [...fees].filter(([k]) => k !== g.chain).sort((a, b) => b[1] - a[1])) if (want > 0) want -= take(from, g.chain, 'fees', fees, want)
    // 3. Other chains' gas above their targets, most first.
    for (const [from] of [...spare].filter(([k]) => k !== g.chain).sort((a, b) => b[1] - a[1])) if (want > 0) want -= take(from, g.chain, 'gas', spare, want)
    filled.set(g.chain, (filled.get(g.chain) ?? 0) + start - want)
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

/**
 * What a paymaster's deposit is topped up by, in USD: up to 80% of the chain's target after a full relayer. Nothing while
 * it is within a tenth of that, so the relayer is not emptied into it a fraction of a cent at a time.
 */
export function depositGap(targetUsd: number, relayerFullUsd: number, depositUsd: number) {
  const want = (targetUsd - relayerFullUsd) * 0.8
  return want > 0 && depositUsd < want * 0.9 ? want - depositUsd : 0
}

/** Down to the cent, never up: rounding up asks a wallet for more than it holds. (The 1e-6 absorbs float noise.) */
const round = (x: number) => Math.floor(x * 100 + 1e-6) / 100

/** How long a bridge's stated minimum is believed: it moves with fees, so it is asked again. */
export const MINIMUM_TTL_MS = 6 * 3600_000

/**
 * Remembers "try at least N" refusals by route, so a round doesn't ask again for an amount
 * the bridge has already called too small. Amounts are in the origin asset's base units.
 */
export function bridgeMinimums() {
  const seen = new Map<string, { min: bigint; at: number }>()
  return {
    learn(route: string, error: string, now = Date.now()) {
      const min = /(?:too low|minimum).*at least (\d+)/i.exec(error)?.[1]
      if (min) seen.set(route, { min: BigInt(min), at: now })
    },
    tooSmall(route: string, amount: bigint, now = Date.now()) {
      const s = seen.get(route)
      return !!s && now - s.at < MINIMUM_TTL_MS && amount < s.min
    },
  }
}
