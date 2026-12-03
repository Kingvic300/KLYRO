/**
 * Savings pots: money set aside inside the wallet's USDC balance for a goal ("Rent", "Japa fund").
 * Nothing moves on the network and nothing earns interest: a pot is a label on part of the balance,
 * kept on this device, so Home can show what is free to spend. Sending more than is free still
 * works; Pay just warns first.
 */
import { getState, setState, uid, type Pot } from './store'

export function newPot(name: string, goalNgn: number): Pot {
  const p: Pot = { id: uid(), name: name.trim(), goalNgn, savedUsdc: 0, createdAt: Date.now() }
  setState((s) => ({ ...s, pots: [...s.pots, p] }))
  return p
}

export function movePot(id: string, deltaUsdc: number) {
  setState((s) => ({ ...s, pots: s.pots.map((p) => (p.id === id ? { ...p, savedUsdc: Math.max(0, +(p.savedUsdc + deltaUsdc).toFixed(7)) } : p)) }))
}

export function removePot(id: string) {
  setState((s) => ({ ...s, pots: s.pots.filter((p) => p.id !== id), roundUpPot: s.roundUpPot === id ? null : s.roundUpPot }))
}

export const inPots = (pots: Pot[] = getState().pots) => pots.reduce((n, p) => n + p.savedUsdc, 0)

/** The change from rounding a bill up to the next ₦100, in naira (0 when it is already round). */
export const roundUpOf = (ngn: number) => Math.ceil(ngn / 100) * 100 - ngn

/** After a bill: set the round-up aside in the chosen pot. */
export function addRoundUp(ngn: number, ngnPerUsd: number) {
  const { roundUpPot, pots } = getState()
  const diff = roundUpOf(ngn)
  if (!roundUpPot || !diff || !ngnPerUsd || !pots.some((p) => p.id === roundUpPot)) return 0
  movePot(roundUpPot, diff / ngnPerUsd)
  return diff
}
