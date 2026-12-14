/**
 * The person's own Solana wallet, as they added it (read-only: Klyro holds no Solana account). Its SOL
 * shows beside the other coins and counts in the balance.
 */
import { useEffect, useMemo, useState } from 'react'
import { market } from './stellar'
import { setState, uid, useStore } from './store'

export function useMySolana() {
  const wallets = useStore((s) => s.watchWallets)
  return useMemo(() => wallets.filter((w) => w.chain === 'solana').map((w) => w.address), [wallets])
}

export const addMySolana = (address: string) =>
  setState((s) => (s.watchWallets.some((w) => w.chain === 'solana' && w.address === address) ? s : { ...s, watchWallets: [...s.watchWallets, { id: uid(), chain: 'solana' as const, address, label: 'Solana' }].slice(-20) }))

/** `balances` with the SOL in the person's Solana wallet added. Unchanged when none is added. */
export function useWithSolana(balances: Record<string, string> | undefined) {
  const addresses = useMySolana()
  const key = addresses.join()
  const [sol, setSol] = useState<{ key: string; amount: number } | null>(null)
  useEffect(() => {
    if (!key) return
    let live = true
    const load = () =>
      Promise.all(key.split(',').map((a) => market.balances('solana', a).then((r) => r.holdings.find((h) => h.symbol === 'SOL')?.amount ?? 0))).then(
        (all) => live && setSol({ key, amount: all.reduce((n, x) => n + x, 0) }),
        // Unreadable right now: keep what was last read rather than show zero.
        () => {},
      )
    void load()
    const t = setInterval(() => !document.hidden && void load(), 60_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [key])
  return useMemo(() => (balances && key && sol?.key === key ? { ...balances, SOL: String(Number(balances.SOL ?? 0) + sol.amount) } : balances), [balances, key, sol])
}
