/** Settings kept on this phone. */
import { useSyncExternalStore } from 'react'
import { read, write } from './storage'

export interface Prefs {
  hideBalance: boolean
  /** Ask for a fingerprint or face when the app is opened again. */
  lock: boolean
  /** Whether amounts are typed in naira or in the coin. */
  inNaira: boolean
}
const DEFAULTS: Prefs = { hideBalance: false, lock: true, inNaira: true }
let current: Prefs | null = null
const subs = new Set<() => void>()
export const prefs = () => (current ??= { ...DEFAULTS, ...read<Partial<Prefs>>('klyro.prefs') })
export function setPrefs(p: Partial<Prefs>) {
  current = { ...prefs(), ...p }
  write('klyro.prefs', current)
  subs.forEach((f) => f())
}
/** After signing out: back to the defaults. */
export function resetPrefs() {
  current = null
  subs.forEach((f) => f())
}
export const usePrefs = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), prefs)
