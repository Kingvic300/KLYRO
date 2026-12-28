/**
 * My Mix: how someone wants their money split between coins, and the swaps that bring it back there. The plan is worked out
 * afresh from what is held each time, so nothing here has to remember how far along it is. It never moves money: each step
 * opens Swap with the coin and amount filled in, and is reviewed and signed there.
 */

/** Share of each coin in percent. Whatever is not given to a coin is dollars. */
export type Mix = Record<string, number>
export interface Held {
  symbol: string
  /** The network's name on screen, and its id in lib/max and in Swap's links. */
  network: string
  where: string
  amount: number
}
export interface Step {
  kind: 'sell' | 'buy' | 'move'
  symbol: string
  network: string
  /** In the coin that is paid: the coin itself, or USDC. */
  amount: string
  pays: string
  usd: number
  to: string
  /** The dollars for it are not in the Klyro balance yet: it comes after the steps before it. */
  waits?: boolean
}
export interface Plan {
  total: number
  rows: { symbol: string; usd: number; now: number; want: number }[]
  steps: Step[]
  /** The furthest any coin is from its share, in points. */
  off: number
}

/** The coins a mix can have, and the network a purchase of each arrives on. Dollars first. */
export const COINS: { symbol: string; name: string; network: string; where: string }[] = [
  { symbol: 'USDC', name: 'Dollars', network: 'Stellar', where: 'stellar' },
  { symbol: 'BTC', name: 'Bitcoin', network: 'Bitcoin', where: 'btc' },
  { symbol: 'ETH', name: 'Ether', network: 'Base', where: 'base' },
  { symbol: 'XLM', name: 'Stellar Lumens', network: 'Stellar', where: 'stellar' },
  { symbol: 'SUI', name: 'Sui', network: 'Sui', where: 'sui' },
  { symbol: 'MON', name: 'Monad', network: 'Monad', where: 'monad' },
  { symbol: 'INJ', name: 'Injective', network: 'Injective', where: 'injective' },
]
export const PRESETS: { id: string; name: string; mix: Mix }[] = [
  { id: 'dollars', name: 'All dollars', mix: {} },
  { id: 'mostly', name: 'Mostly dollars', mix: { BTC: 20, ETH: 10 } },
  { id: 'half', name: 'Half and half', mix: { BTC: 30, ETH: 20 } },
]
export const dollars = (mix: Mix) => 100 - Object.values(mix).reduce((a, n) => a + n, 0)
/** Shares are whole percents, never more than everything. */
export const validMix = (m: unknown): m is Mix =>
  !!m && typeof m === 'object' && Object.entries(m).every(([s, n]) => s !== 'USDC' && COINS.some((c) => c.symbol === s) && Number.isInteger(n) && n > 0 && n <= 100) && dollars(m as Mix) >= 0

/** Smaller swaps lose too much to fees; and a coin within a few points of its share is left alone. */
export const LEAST_USD = 5
const CLOSE = 0.03
/** Kept on each network for its fees (lib/max.ts has the exact amount; Swap applies it). */
const KEEP_USD = 0.5
/** Klyro's and the bridge's fees come on top of a purchase. */
const WITH_FEES = 1.01
const FLAT_USD = 0.15

const down = (n: number, places: number) => {
  const f = 10 ** places
  const s = (Math.floor(n * f + 1e-6) / f).toFixed(places)
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}
/** Four figures are plenty for a share of your money, and can be read at a glance: 0.0123, 1234. */
const brief = (n: number) => down(n, Math.min(8, Math.max(0, 3 - Math.floor(Math.log10(n)))))
const link = (q: Record<string, string>) => `/app/swap?${new URLSearchParams(q)}`

/** Null when a coin that is held or wanted has no price: a plan made on a guess would sell the wrong thing. */
export function planMix(held: Held[], prices: Record<string, number>, mix: Mix): Plan | null {
  const price = (s: string) => (s === 'USDC' ? 1 : (prices[s] ?? 0))
  const known = held.filter((h) => h.amount > 0 && COINS.some((c) => c.symbol === h.symbol))
  if ([...known.map((h) => h.symbol), ...Object.keys(mix)].some((s) => !(price(s) > 0))) return null
  const usdOf = (s: string) => known.filter((h) => h.symbol === s).reduce((n, h) => n + h.amount * price(s), 0)
  const total = COINS.reduce((n, c) => n + usdOf(c.symbol), 0)
  const want = (s: string) => (s === 'USDC' ? dollars(mix) : (mix[s] ?? 0))
  const rows = COINS.map((c) => ({ symbol: c.symbol, usd: usdOf(c.symbol), now: total ? (usdOf(c.symbol) / total) * 100 : 0, want: want(c.symbol) })).filter((r) => r.usd >= 0.01 || r.want > 0)
  const off = total ? Math.max(0, ...rows.map((r) => Math.abs(r.now - r.want))) : 0
  const least = Math.max(LEAST_USD, total * CLOSE)
  const gap = (r: { usd: number; want: number }) => (total * r.want) / 100 - r.usd

  const steps: Step[] = []
  let coming = 0
  for (const r of rows.filter((x) => x.symbol !== 'USDC' && -gap(x) >= least).sort((a, b) => gap(a) - gap(b))) {
    // From the network that holds the most of it; anything left shows up as the next step once this one lands.
    const from = known.filter((h) => h.symbol === r.symbol).sort((a, b) => b.amount - a.amount)[0]!
    const usd = Math.min(-gap(r), from.amount * price(r.symbol) - KEEP_USD)
    if (usd < LEAST_USD) continue
    const amount = brief(usd / price(r.symbol))
    steps.push({ kind: 'sell', symbol: r.symbol, network: from.network, amount, pays: r.symbol, usd, to: link({ from: r.symbol, ...(from.where === 'stellar' || from.where === 'sui' || from.where === 'btc' ? {} : { on: from.where }), amount }) })
    // SUI is swapped on Sui, so its dollars stay there.
    if (from.where !== 'sui') coming += usd * 0.98
  }

  const here = known.filter((h) => h.symbol === 'USDC' && h.where === 'stellar').reduce((n, h) => n + h.amount, 0)
  const onSui = known.filter((h) => h.symbol === 'USDC' && h.where === 'sui').reduce((n, h) => n + h.amount, 0)
  // Swap buys SUI with the dollars on Sui when there are more of them there than in the Klyro balance.
  const suiPays = onSui > here
  const buys = rows.filter((x) => x.symbol !== 'USDC' && gap(x) >= least).sort((a, b) => gap(b) - gap(a))
  const needed = buys.filter((r) => !(suiPays && r.symbol === 'SUI')).reduce((n, r) => n + gap(r) * WITH_FEES + FLAT_USD, 0)
  // Purchases are paid from the Klyro balance. Dollars on another network are brought there first; Swap can't do that from Sui or Injective.
  let short = needed - here - coming
  for (const h of known.filter((x) => x.symbol === 'USDC' && !['stellar', 'sui', 'injective'].includes(x.where)).sort((a, b) => b.amount - a.amount)) {
    const usd = Math.min(short * 1.01 + KEEP_USD, h.amount - KEEP_USD)
    if (short < 0.01 || usd < LEAST_USD) continue
    const amount = down(usd, 2)
    steps.push({ kind: 'move', symbol: 'USDC', network: h.network, amount, pays: 'USDC', usd, to: link({ from: 'USDC', on: h.where, amount }) })
    short -= usd
    coming += usd
  }
  let left = here - KEEP_USD
  let later = coming
  for (const r of buys) {
    const cost = (usd: number) => usd * WITH_FEES + FLAT_USD
    const inPlace = suiPays && r.symbol === 'SUI'
    const usd = Math.min(gap(r), inPlace ? onSui / WITH_FEES : (left + later - FLAT_USD) / WITH_FEES)
    if (usd < LEAST_USD) continue
    const waits = !inPlace && cost(usd) > left
    const c = COINS.find((x) => x.symbol === r.symbol)!
    const amount = down(usd, 2)
    steps.push({ kind: 'buy', symbol: r.symbol, network: c.network, amount, pays: 'USDC', usd, to: link({ from: 'USDC', to: r.symbol, ...(c.where === 'stellar' || c.where === 'sui' ? {} : { on: c.where }), amount }), ...(waits ? { waits } : {}) })
    const paid = inPlace ? 0 : cost(usd)
    later -= Math.max(0, paid - Math.max(0, left))
    left = Math.max(0, left - paid)
  }
  return { total, rows, steps, off }
}

/** What Swap was opened with: a coin to pay (and the network it is on), one to get (and the network to put it on), an amount. */
export function askedSwap(search: string): { from?: string; to?: string; on?: string; amount?: string } {
  const q = new URLSearchParams(search)
  const coin = (k: string) => (/^[a-z]{2,6}$/i.test(q.get(k) ?? '') ? q.get(k)!.toUpperCase() : undefined)
  const amount = q.get('amount') ?? ''
  return { from: coin('from'), to: coin('to'), on: /^[a-z]{2,12}$/.test(q.get('on') ?? '') ? q.get('on')! : undefined, amount: /^\d{1,12}(\.\d{1,9})?$/.test(amount) && Number(amount) > 0 ? amount : undefined }
}

/* ------------------------------------------------------------------ kept on this device */

const KEY = (wallet: string) => `klyro.mix.${wallet}`
const SENT = (wallet: string) => `klyro.mix.sent.${wallet}`
export function savedMix(wallet: string): Mix | null {
  try {
    const m = JSON.parse(localStorage.getItem(KEY(wallet)) ?? 'null')
    return validMix(m) ? m : null
  } catch {
    return null
  }
}
export const saveMix = (wallet: string, mix: Mix | null) => (mix ? localStorage.setItem(KEY(wallet), JSON.stringify(mix)) : localStorage.removeItem(KEY(wallet)))

/** A step was opened when this much was held. */
export const stepOpened = (wallet: string, total: number) => localStorage.setItem(SENT(wallet), JSON.stringify({ at: Date.now(), total }))
const HOUR = 3600_000
/** After a step, money missing from the total is most likely still between networks: planning without it would sell too much. */
export function stillMoving(wallet: string, total: number): boolean {
  try {
    const s = JSON.parse(localStorage.getItem(SENT(wallet)) ?? 'null') as { at: number; total: number } | null
    return !!s && Date.now() - s.at < 2 * HOUR && s.total - total >= Math.max(3, s.total * 0.02)
  } catch {
    return false
  }
}
export const forgetStep = (wallet: string) => localStorage.removeItem(SENT(wallet))
