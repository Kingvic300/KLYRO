/**
 * Every chain account beyond Stellar and Starknet (which have their own live state): Sui, EVM networks,
 * Solana. Balances are read on mainnet by the market service, so the one balance counts real money on
 * every chain the person has an account on. One shared copy, polled every POLL ms while the app is
 * visible and something shows it, and read again as soon as the tab comes back.
 */
import { useEffect, useState } from 'react'
import { identity, market, mergeBalances, myAddress, sui, type ChainId } from '../lib/stellar'

const POLL = 10_000
/** Which accounts exist changes rarely: that list is asked for once a minute, or at once after an action. */
const ACCOUNTS_FOR = 60_000
/** Klyro chain → the market service's chain id ('evm' reads one 0x address on every EVM network). */
const MARKET: Record<string, ChainId | 'evm'> = { sui: 'sui', evm: 'evm', solana: 'solana' }

/** Last balances per wallet, kept on this device so the total shows at once and updates when the read lands. */
export const CHAIN_CACHE = 'klyro.chainBalances'
const cached = (): Record<string, string> | null => {
  try {
    const c = JSON.parse(localStorage.getItem(CHAIN_CACHE) ?? 'null') as { wallet: string; b: Record<string, string> } | null
    return c && c.wallet === myAddress() ? c.b : null
  } catch {
    return null
  }
}
const keep = (b: Record<string, string>) => {
  try {
    const wallet = myAddress()
    if (wallet) localStorage.setItem(CHAIN_CACHE, JSON.stringify({ wallet, b }))
  } catch {
    /* ignore */
  }
}

let shared: Record<string, string> | null = cached()
const subs = new Set<(b: Record<string, string> | null) => void>()
let timer: ReturnType<typeof setInterval> | null = null
let inflight: Promise<void> | null = null

/** Reads every chain again now: one read at a time, and a failed read still marks the balances loaded. */
function load() {
  inflight ??= read()
    .catch(() => {
      shared ??= {}
    })
    .then(() => subs.forEach((f) => f(shared)))
    .finally(() => (inflight = null))
  return inflight
}

let last = 0
/** Re-reads Sui, EVM and Solana balances now, e.g. after a send or a pull to refresh (at most every 5s). */
export const refreshChainBalances = () => {
  if (Date.now() - last < 5_000) return inflight ?? Promise.resolve()
  last = Date.now()
  list = null
  return load()
}

let list: { wallet: string | null; at: number; me: Awaited<ReturnType<typeof identity.accounts>> } | null = null
async function accountList(wallet: string | null) {
  if (list && list.wallet === wallet && Date.now() - list.at < ACCOUNTS_FOR) return list.me
  const me = await identity.accounts()
  list = { wallet, at: Date.now(), me }
  return me
}

async function read() {
  // The account's own addresses, as the server records them: one Sui address on every device, even
  // one whose passkey controls a different Sui address (a native Sui address is one passkey's).
  const wallet = myAddress()
  // Sui runs alongside the account list and the market reads, not before them.
  const suiP = wallet ? sui.config().then((c) => (c.enabled && c.network === 'mainnet' ? sui.home(wallet) : null)).catch(() => null) : Promise.resolve(null)
  const me = await accountList(wallet).catch(() => null)
  // Sui: the shared account and anything still at the old address (read below, not from the account list).
  const accounts = (me?.accounts ?? []).filter((a) => a.chain !== 'sui' && (a.network === 'mainnet' || a.chain === 'evm'))
  // One read per (chain, address): EVM networks share an address.
  const seen = new Set<string>()
  const reads = accounts.flatMap((a) => {
    const chain = MARKET[a.chain]
    const key = `${chain}:${a.address.toLowerCase()}`
    if (!chain || seen.has(key)) return []
    seen.add(key)
    return [market.balances(chain, a.address).then((r) => Object.fromEntries(r.holdings.filter((h) => h.amount > 0).map((h) => [h.symbol, String(h.amount)])), () => null)]
  })
  const positive = (b: Record<string, string> | null) => (b ? Object.fromEntries(Object.entries(b).filter(([, v]) => Number(v) > 0)) : null)
  const [suiHome, ...lists] = await Promise.all([suiP, ...reads])
  const suiLists = suiHome ? [suiHome.balances, ...suiHome.earlier.map((e) => e.balances)] : []
  shared = mergeBalances(...lists, ...suiLists.map(positive)) ?? {}
  keep(shared)
}

const poll = () => {
  if (!document.hidden) load()
}
let returned = 0
/** Back to the tab: 'visibilitychange' and 'focus' fire together, so once per 5s. Not counted in `last`: a passkey prompt also returns focus, and must not hold back the re-read after a send. */
const onVisible = () => {
  if (document.hidden || Date.now() - returned < 5_000) return
  returned = Date.now()
  load()
}

export function useChainBalances() {
  const [b, setB] = useState(shared)
  useEffect(() => {
    subs.add(setB)
    if (subs.size === 1) {
      load()
      timer = setInterval(poll, POLL)
      document.addEventListener('visibilitychange', onVisible)
      window.addEventListener('focus', onVisible)
      window.addEventListener('online', onVisible)
    }
    return () => {
      subs.delete(setB)
      if (subs.size) return
      if (timer) clearInterval(timer)
      timer = null
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [])
  return b
}
