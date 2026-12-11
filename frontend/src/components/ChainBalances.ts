/**
 * Every chain account beyond Stellar and Starknet (which have their own live state): Sui, EVM networks,
 * Solana. Balances are read on mainnet by the market service, so the one balance counts real money on
 * every chain the person has an account on. One shared copy, polled while something shows it.
 */
import { useEffect, useState } from 'react'
import { identity, market, mergeBalances, myPasskey, type ChainId } from '../lib/stellar'
import { fromB64 } from '../lib/bytes'

const POLL = 60_000
/** Klyro chain → the market service's chain id ('evm' reads one 0x address on every EVM network). */
const MARKET: Record<string, ChainId | 'evm'> = { sui: 'sui', evm: 'evm', solana: 'solana' }

let shared: Record<string, string> | null = null
const subs = new Set<(b: Record<string, string> | null) => void>()
let timer: ReturnType<typeof setInterval> | null = null

/**
 * This device's passkey controls a native Sui address: worked out here, so it counts even when the
 * server has Sui switched off (and so has no Sui account on record).
 */
async function mySuiAddress() {
  const rec = myPasskey()
  if (!rec || rec.kind === 'browser') return null
  const { suiAddressOf } = await import('@klyro/sdk/verify/sui')
  try {
    return suiAddressOf(fromB64(rec.publicKey))
  } catch {
    return null
  }
}

async function load() {
  const [me, suiAddr] = await Promise.all([identity.accounts().catch(() => null), mySuiAddress()])
  const accounts = [...(me?.accounts ?? []), ...(suiAddr ? [{ chain: 'sui', address: suiAddr }] : [])]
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
