/** The person's money: what they hold on every network, and what it is worth in naira. */
import { useCallback, useEffect } from 'react'
import { klyro } from './klyro'
import { onMoneyMoved, useQuery } from './query'
import { useSession } from './session'
import type { AccountState } from './types'

const PRICE_ID: Record<string, string> = { XLM: 'stellar', USDC: 'usd-coin', USDT: 'tether', SOL: 'solana', ETH: 'ethereum', STRK: 'starknet', SUI: 'sui', BNB: 'binancecoin', POL: 'polygon-ecosystem-token', AVAX: 'avalanche-2', BTC: 'bitcoin', TRX: 'tron', APT: 'aptos', MON: 'monad', GNOT: 'gno-land', INJ: 'injective-protocol' }
/** Each network's name for the balance service. 'evm' reads one address on every EVM network. */
const CHAIN: Record<string, string> = { evm: 'evm', solana: 'solana', bitcoin: 'bitcoin' }

/** Adds holdings up by coin. */
export function addUp(lists: (Record<string, string | number> | null | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const l of lists) for (const [k, v] of Object.entries(l ?? {})) out[k] = (out[k] ?? 0) + (Number(v) || 0)
  return out
}

/** The Klyro balance (Stellar), which is what this app pays from. */
export function useBalance() {
  const address = useSession()?.address
  const q = useQuery<AccountState>(address ? `state:${address}` : null, () => klyro.state(address!), { every: 10_000, keep: true })
  useEffect(() => onMoneyMoved(() => void q.reload()), [q.reload])
  return q
}

export interface Elsewhere {
  held: Record<string, number>
  /** False: some networks did not answer, so there may be more. */
  complete: boolean
}
/** Coins on other networks, made in the web app. Shown here, moved there. */
export async function readElsewhere(address: string): Promise<Elsewhere> {
  let complete = true
  const missed = () => ((complete = false), null)
  const suiP = klyro.suiConfig().then((c) => (c.enabled && c.network === 'mainnet' ? klyro.sui(address) : null)).catch(missed)
  const { accounts } = await klyro.accounts()
  const seen = new Set<string>()
  const reads = accounts.flatMap((a) => {
    const chain = CHAIN[a.chain]
    const key = `${chain}:${a.address}`.toLowerCase()
    if (!chain || seen.has(key) || (a.network !== 'mainnet' && a.chain !== 'evm')) return []
    seen.add(key)
    return [klyro.balancesOf(chain, a.address).then((r) => addUp(r.holdings.map((h) => ({ [h.symbol]: h.amount }))), missed)]
  })
  const [sui, ...lists] = await Promise.all([suiP, ...reads])
  const all = addUp([...lists, ...(sui ? [sui.balances, ...sui.earlier.map((e) => e.balances)] : [])])
  return { held: Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0)), complete }
}
export function useElsewhere() {
  const s = useSession()
  // Asked only once signed in: opening the app must not ask for a fingerprint by itself.
  const q = useQuery<Elsewhere>(s?.token ? `elsewhere:${s.address}` : null, () => readElsewhere(s!.address), { every: 60_000, keep: true })
  return q
}

export interface Holding {
  symbol: string
  amount: number
  usd: number | null
  change: number
}
export function worthOf(held: Record<string, number>, prices: Record<string, { usd: number; usd_24h_change?: number }> | undefined, rate: number | null) {
  const rows: Holding[] = Object.entries(held)
    .map(([symbol, amount]) => {
      const p = prices?.[PRICE_ID[symbol] ?? '']
      // USDC counts as a dollar before prices load.
      const price = p?.usd ?? (symbol === 'USDC' ? 1 : null)
      return { symbol, amount, usd: price === null ? null : amount * price, change: p?.usd_24h_change ?? 0 }
    })
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.symbol.localeCompare(b.symbol))
  // A coin with no price is left out of the total, and said so.
  const unpriced = rows.filter((r) => r.usd === null && r.amount > 0).map((r) => r.symbol)
  const usd = rows.reduce((n, r) => n + (r.usd ?? 0), 0)
  return { rows, usd, ngn: rate === null ? null : usd * rate, unpriced }
}

export function useRate() {
  const q = useQuery('ngn', () => klyro.ngn(), { every: 60_000, keep: true })
  return q.data?.rate ?? null
}
export function useWorth(held: Record<string, number> | undefined) {
  const rate = useRate()
  const ids = Object.keys(held ?? {})
    .map((s) => PRICE_ID[s])
    .filter((x): x is string => !!x)
    .sort()
  const prices = useQuery(ids.length ? `prices:${ids.join()}` : null, () => klyro.prices(ids), { every: 60_000, keep: true })
  return held ? { ...worthOf(held, prices.data, rate), rate } : null
}
/** Naira for one USDC and one XLM, null until known. */
export function useNairaPrices() {
  const w = useWorth(ONE)
  return useCallback(
    (asset?: string) => {
      const r = w?.rows.find((x) => x.symbol === asset)
      return r?.usd && w?.rate ? r.usd * w.rate : null
    },
    [w?.rate, w?.rows.map((r) => r.usd).join()], // eslint-disable-line react-hooks/exhaustive-deps
  )
}
const ONE = { USDC: 1, XLM: 1 }
