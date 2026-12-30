/**
 * Bank accounts kept for the next cash-out. On this device only, and only when the person asks: Klyro's server never keeps a full
 * account number. Each belongs to one wallet, so another account opened on the same device does not see it.
 */
import { newest, withBank, type SavedBank } from './banks'
import { setState, uid, useStore } from './store'

export function useSavedBanks(): SavedBank[] {
  const wallet = useStore((s) => s.stellar?.address)
  const all = useStore((s) => s.savedBanks)
  return newest(all.filter((b) => b.wallet === wallet))
}

export const saveBank = (b: Omit<SavedBank, 'id' | 'usedAt'>) => setState((s) => ({ ...s, savedBanks: withBank(s.savedBanks, { ...b, id: uid(), usedAt: Date.now() }) }))
export const restoreBank = (b: SavedBank) => setState((s) => ({ ...s, savedBanks: withBank(s.savedBanks, b) }))
export const removeBank = (id: string) => setState((s) => ({ ...s, savedBanks: s.savedBanks.filter((b) => b.id !== id) }))
/** Paid just now, so it comes first next time. */
export const usedBank = (id: string) => setState((s) => ({ ...s, savedBanks: s.savedBanks.map((b) => (b.id === id ? { ...b, usedAt: Date.now() } : b)) }))
