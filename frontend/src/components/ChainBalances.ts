/**
 * Every chain account beyond Stellar and Starknet (which have their own live state): Sui, EVM networks,
 * Solana. Balances are read on mainnet by the market service, so the one balance counts real money on
 * every chain the person has an account on. One shared copy, polled while something shows it.
 */
import { useEffect, useState } from 'react'
import { identity, market, mergeBalances, type ChainId } from '../lib/stellar'

const POLL = 60_000
/** Klyro chain → the market service's chain id ('evm' reads one 0x address on every EVM network). */
const MARKET: Record<string, ChainId | 'evm'> = { sui: 'sui', evm: 'evm', solana: 'solana' }

let shared: Record<string, string> | null = null
const subs = new Set<(b: Record<string, string> | null) => void>()
let timer: ReturnType<typeof setInterval> | null = null

async function load() {
  // The account's own addresses, as the server records them: one Sui address on every device, even
  // one whose passkey controls a different Sui address (a native Sui address is one passkey's).
  const me = await identity.accounts().catch(() => null)
  const accounts = (me?.accounts ?? []).filter((a) => a.network === 'mainnet' || a.chain === 'evm')
  if (!accounts.length) return
  // One read per (chain, address): EVM networks share an address.
  const seen = new Set<string>()
  const reads = accounts.flatMap((a) => {
    const chain = MARKET[a.chain]
    const key = `${chain}:${a.address.toLowerCase()}`
    if (!chain || seen.has(key)) return []
    seen.add(key)
    return [market.balances(chain, a.address).then((r) => Object.fromEntries(r.holdings.filter((h) => h.amount > 0).map((h) => [h.symbol, String(h.amount)])), () => null)]
  })
  shared = mergeBalances(...(await Promise.all(reads))) ?? {}
  subs.forEach((f) => f(shared))
}

export function useChainBalances() {
  const [b, setB] = useState(shared)
  useEffect(() => {
    subs.add(setB)
    if (subs.size === 1) {
      load()
      timer = setInterval(load, POLL)
    }
    return () => {
      subs.delete(setB)
      if (!subs.size && timer) clearInterval(timer)
    }
  }, [])
  return b
}
