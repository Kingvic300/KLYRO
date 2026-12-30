/**
 * The person's Solana addresses: the wallet's own (lib/sol.ts), then any they added to watch. Their SOL, and the USDC and USDT of the
 * wallet's own, show beside the other coins and count in the balance.
 */
import { useEffect, useMemo, useState } from 'react'
import { market, myAddress, sol as own } from './stellar'
import { setState, uid, useStore } from './store'

const OWN = (wallet: string) => `klyro.solana.own.${wallet}`
/** The wallet's own Solana address, as this device last heard it. */
export const ownSolana = () => {
  const wallet = myAddress()
  return wallet ? localStorage.getItem(OWN(wallet)) : null
}
export const rememberOwnSolana = (wallet: string, address: string) => {
  localStorage.setItem(OWN(wallet), address)
  window.dispatchEvent(new Event('klyro:solana'))
}

/** Own address first: that is where a swap into SOL lands. */
export function useMySolana() {
  const wallets = useStore((s) => s.watchWallets)
  const [mine, setMine] = useState(ownSolana)
  useEffect(() => {
    const read = () => setMine(ownSolana())
    read()
    window.addEventListener('klyro:solana', read)
    return () => window.removeEventListener('klyro:solana', read)
  }, [])
  return useMemo(() => [...new Set([...(mine ? [mine] : []), ...wallets.filter((w) => w.chain === 'solana').map((w) => w.address)])], [wallets, mine])
}

export const addMySolana = (address: string) =>
  setState((s) => (s.watchWallets.some((w) => w.chain === 'solana' && w.address === address) ? s : { ...s, watchWallets: [...s.watchWallets, { id: uid(), chain: 'solana' as const, address, label: 'Solana' }].slice(-20) }))

/** `balances` with the SOL in the person's Solana wallet added. Unchanged when none is added. */
export function useWithSolana(balances: Record<string, string> | undefined) {
  const addresses = useMySolana()
  const key = addresses.join()
  // Made on another device: this one learns of it here.
  useEffect(() => {
    const wallet = myAddress()
    if (wallet && !ownSolana()) own.get(wallet).then((w) => w.address && rememberOwnSolana(wallet, w.address), () => {})
  }, [])
  const [sol, setSol] = useState<{ key: string; amount: number; usdc: number; usdt: number } | null>(null)
  useEffect(() => {
    if (!key) return
    let live = true
    const load = () =>
      Promise.all(
        key.split(',').map(async (a) => {
          if (a === ownSolana()) {
            const w = await own.get(myAddress()!)
            if (w.address && w.balanceKnown === false) throw new Error('unread')
            return { sol: Number(w.sol) / 1e9, usdc: Number(w.usdc) / 1e6, usdt: Number(w.usdt ?? 0) / 1e6 }
          }
          return market.balances('solana', a).then((r) => ({ sol: r.holdings.find((h) => h.symbol === 'SOL')?.amount ?? 0, usdc: 0, usdt: 0 }))
        }),
      ).then(
        (all) => live && setSol({ key, amount: all.reduce((n, x) => n + x.sol, 0), usdc: all.reduce((n, x) => n + x.usdc, 0), usdt: all.reduce((n, x) => n + x.usdt, 0) }),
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
  return useMemo(() => (balances && key && sol?.key === key ? { ...balances, SOL: String(Number(balances.SOL ?? 0) + sol.amount), ...(sol.usdc > 0 ? { USDC: String(+(Number(balances.USDC ?? 0) + sol.usdc).toFixed(7)) } : {}), ...(sol.usdt > 0 ? { USDT: String(+(Number(balances.USDT ?? 0) + sol.usdt).toFixed(7)) } : {}) } : balances), [balances, key, sol])
}
