/** Reading from the server: one copy of each answer, shared by every screen, read again when it is stale or something changed. */
import { useCallback, useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { read, write } from './storage'

interface Entry {
  data?: unknown
  error?: Error
  at: number
  inflight?: Promise<void>
  subs: Set<() => void>
}
const cache = new Map<string, Entry>()
const entry = (key: string) => {
  let e = cache.get(key)
  if (!e) cache.set(key, (e = { at: 0, subs: new Set() }))
  return e
}
const KEEP = 'klyro.cache.'

function load(key: string, fn: () => Promise<unknown>, keep: boolean) {
  const e = entry(key)
  e.inflight ??= fn()
    .then(
      (data) => {
        // Signed out meanwhile: this answer is about someone who is gone.
        if (cache.get(key) !== e) return
        Object.assign(e, { data, error: undefined, at: Date.now() })
        if (keep) write(KEEP + key, data)
      },
      // The last answer stays: a flaky network must not show the balance as gone.
      (error: Error) => void Object.assign(e, { error, at: Date.now() }),
    )
    .finally(() => {
      e.inflight = undefined
      e.subs.forEach((f) => f())
    })
  return e.inflight
}

export interface Query<T> {
  data: T | undefined
  error: Error | undefined
  loading: boolean
  reload: () => Promise<void>
}
/**
 * `key` null: not yet. `every`: read again this often while on screen. `keep`: remember the answer on this phone, so the next start
 * shows it at once.
 */
export function useQuery<T>(key: string | null, fn: () => Promise<T>, o: { every?: number; keep?: boolean } = {}): Query<T> {
  const { every, keep = false } = o
  const [, render] = useState(0)
  const reload = useCallback(async () => {
    if (!key) return
    // One already under way may be older than the change that asked for this.
    await entry(key).inflight
    await load(key, fn, keep)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    if (!key) return
    const e = entry(key)
    const f = () => render((n) => n + 1)
    e.subs.add(f)
    if (keep && e.data === undefined) {
      const saved = read<T>(KEEP + key)
      if (saved !== null) ((e.data = saved), f())
    }
    const go = () => void load(key, fn, keep)
    if (Date.now() - e.at > 3_000) go()
    const t = every ? setInterval(() => AppState.currentState === 'active' && go(), every) : undefined
    const back = AppState.addEventListener('change', (s) => s === 'active' && Date.now() - e.at > 5_000 && go())
    return () => {
      e.subs.delete(f)
      clearInterval(t)
      back.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, every])
  const e = key ? cache.get(key) : undefined
  return { data: e?.data as T | undefined, error: e?.error, loading: !!key && e?.data === undefined && !e?.error, reload }
}

let refreshers = new Set<() => void>()
/** Runs after a payment: balances and history read themselves again. */
export function onMoneyMoved(f: () => void) {
  refreshers.add(f)
  return () => void refreshers.delete(f)
}
export const moneyMoved = () => refreshers.forEach((f) => f())

export function clearCache() {
  const subs = [...cache.values()].flatMap((e) => [...e.subs])
  cache.clear()
  subs.forEach((f) => f())
}
