/**
 * Which of a person's dollar balances pays a send, so they need not know what network it is on. Dollars already where the payment is
 * going come first; otherwise any one balance that covers it, and the cheapest of those once each is priced. One balance pays the whole
 * amount: nothing is split between networks, and nothing moves until it is approved.
 */
import { useEffect, useRef, useState } from 'react'

export const DOLLARS = ['USDC', 'USDT']

export interface Source {
  key: string
  asset: string
  /** What it holds, and the most it can send once its own fees are kept back. */
  balance: number
  most: number
  /** The least its route takes. */
  min?: number
  /** `here`: already on that network, in the coin they are to get. `swapped`: there too, but they would get this other dollar instead. */
  way: 'here' | 'stellar' | 'far' | 'swapped'
}

/** No more prices than this are asked for one amount. */
const PRICED = 3
const RANK = { here: 0, stellar: 1, far: 2, swapped: 3 }

/** What can pay all of `amount`, best guess first. More than one: price them. */
export function able(sources: Source[], amount: number): Source[] {
  const all = sources.filter((s) => s.most > 0 && s.most >= amount && !(amount > 0 && s.min && amount < s.min)).sort((a, b) => RANK[a.way] - RANK[b.way] || b.most - a.most)
  if (all[0]?.way === 'here') return [all[0]]
  const crossing = all.filter((s) => s.way !== 'swapped')
  return crossing.length ? crossing.slice(0, PRICED) : all.slice(0, 1)
}

/** Every dollar held, and the most that can go in one payment. */
export const reach = (sources: Source[]) => ({ total: +sources.reduce((n, s) => n + s.balance, 0).toFixed(6), most: Math.max(0, ...sources.map((s) => s.most)) })

/** The one that delivers the most for each dollar paid. Those that gave no price are out; with no price at all, the first guess stands. */
export function cheapest(sources: Source[], rates: Record<string, number | null>): Source | undefined {
  return sources.reduce<Source | undefined>((best, s) => ((rates[s.key] ?? 0) > (best ? (rates[best.key] ?? 0) : 0) ? s : best), undefined) ?? sources[0]
}

/** The balance that pays. `choosing` while prices are out: nothing may be sent then, since the answer can still change. */
export function usePick(sources: Source[], amount: string, topic: string, rate: ((s: Source, amount: string) => Promise<number>) | null) {
  const n = Number(amount) || 0
  const can = able(sources, n)
  const ask = rate && n > 0 && can.length > 1 ? `${topic}|${amount}|${can.map((s) => s.key).join()}` : ''
  const [found, setFound] = useState<{ ask: string; rates: Record<string, number | null> } | null>(null)
  const run = useRef({ can, rate })
  useEffect(() => {
    run.current = { can, rate }
  })
  useEffect(() => {
    if (!ask) return
    let live = true
    const t = setTimeout(async () => {
      const { can, rate } = run.current
      const rates = await Promise.all(can.map((s) => rate!(s, amount).then((r) => [s.key, r] as const, () => [s.key, null] as const)))
      if (live) setFound({ ask, rates: Object.fromEntries(rates) })
    }, 500)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [ask, amount])
  const priced = !!ask && found?.ask === ask
  return { source: priced ? cheapest(can, found!.rates) : can[0], choosing: !!ask && !priced, compared: priced ? can.length : 0 }
}

/** Taken off a coin on another network when it goes to a bank: the swap's share and its flat part, a little over what they are. */
const ROAD = { share: 0.01, flat: 0.2 }
/** The USDC that `most` of a coin on another network is sure to become. */
export const afterRoad = (most: number) => Math.max(0, (most - ROAD.flat) / (1 + ROAD.share))
/** What to send from another network to be left with `usdc`: a first guess, to be priced. */
export const beforeRoad = (usdc: number, most: number) => Math.min(most, Math.ceil((usdc * (1 + ROAD.share) + ROAD.flat) * 100) / 100)

/**
 * The amount whose least naira is what was asked for, given that `guess` pays at least `least`. Whole cents, rounded up, and never more
 * than `most`: then the least comes out lower, and the review shows it.
 */
export function sizeFor(ngn: number, guess: number, least: number, rate: number, most: number) {
  const off = (ngn - least) / rate
  return Math.min(most, Math.max(0.01, Math.ceil((guess + off * (off > 0 ? 1.01 : 0.99)) * 100) / 100))
}
