/**
 * Payments this tab just sent. History shows them at once, before the server's timeline has
 * caught up, then drops them as soon as the timeline lists the same transaction.
 * Kept for this browser session only.
 */
import { useSyncExternalStore } from 'react'

export interface RecentSend {
  hash: string
  to: string
  amount: string
  asset: 'USDC' | 'XLM'
  at: number
}

const KEY = 'klyro.recentSends'
const TTL = 15 * 60_000
const subs = new Set<() => void>()

function load(): RecentSend[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as RecentSend[]
    return list.filter((s) => Date.now() - s.at < TTL)
  } catch {
    return []
  }
}
let items = load()

export function addRecentSend(s: RecentSend) {
  items = [s, ...items.filter((x) => x.hash !== s.hash)].slice(0, 20)
  sessionStorage.setItem(KEY, JSON.stringify(items))
  subs.forEach((f) => f())
}

export function useRecentSends() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => {
        subs.delete(f)
      }
    },
    () => items,
  )
}
