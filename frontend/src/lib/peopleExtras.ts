/** Device-only extras on saved people: pinned favourites and birthdays (MM-DD). Never sent to the server. */
import { useSyncExternalStore } from 'react'

export interface Extra {
  pinned?: boolean
  /** Month and day, "MM-DD": no year is kept. */
  birthday?: string
}
const KEY = 'klyro.people'
let data: Record<string, Extra> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
})()
const subs = new Set<() => void>()

export function setExtra(address: string, patch: Extra) {
  const next = { ...data[address], ...patch }
  data = { ...data, [address]: next }
  if (!next.pinned && !next.birthday) delete data[address]
  localStorage.setItem(KEY, JSON.stringify(data))
  subs.forEach((f) => f())
}

export const usePeopleExtras = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => data,
  )

/** Days until the next "MM-DD", 0 for today. */
export function daysUntil(mmdd: string, now = new Date()) {
  const [m, d] = mmdd.split('-').map(Number)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  let next = new Date(now.getFullYear(), m - 1, d)
  if (next < today) next = new Date(now.getFullYear() + 1, m - 1, d)
  return Math.round((next.getTime() - today.getTime()) / 86_400_000)
}
