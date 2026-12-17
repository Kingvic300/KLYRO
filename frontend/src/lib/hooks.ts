/** Hooks that read a Solana address: balance, slot and portfolio. */
import { useCallback, useEffect, useState } from 'react'
import { getBalance, getSlot } from './solana'

export function useBalance(address: string | undefined) {
  const [lamports, setLamports] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    if (!address) return
    setLoading(true)
    try {
      setLamports(await getBalance(address))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'RPC unavailable')
    } finally {
      setLoading(false)
    }
  }, [address])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 20_000)
    return () => clearInterval(t)
  }, [refresh])

  return { lamports, error, loading, refresh }
}

export function useSlot() {
  const [slot, setSlot] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    const tick = () => getSlot().then((s) => live && setSlot(s)).catch(() => {})
    tick()
    const t = setInterval(tick, 4000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  return slot
}

export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

import { getSolPrice, getUsdcBalance } from './solana'

export interface Portfolio {
  lamports: number | null
  usdc: number | null
  price: number | null // SOL in USDC
  solUsd: number | null
  total: number | null // everything in USDC
  refresh: () => void
}

/** Vault holdings valued in USDC. */
export function usePortfolio(vault: string | undefined): Portfolio {
  const { lamports, refresh: refreshSol } = useBalance(vault)
  const [usdc, setUsdc] = useState<number | null>(null)
  const [price, setPrice] = useState<number | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!vault) return
    let live = true
    const load = () => {
      getUsdcBalance(vault).then((v) => live && setUsdc(v)).catch(() => live && setUsdc((u) => u ?? 0))
      getSolPrice().then((p) => live && setPrice(p)).catch(() => {})
    }
    load()
    const t = setInterval(load, 30_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [vault, tick])

  const solUsd = lamports !== null && price !== null ? (lamports / 1e9) * price : null
  const total = usdc !== null ? usdc + (solUsd ?? 0) : null
  return { lamports, usdc, price, solUsd, total, refresh: () => (refreshSol(), setTick((n) => n + 1)) }
}
