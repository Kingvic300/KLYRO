/**
 * The face each wallet picked for itself (Settings → Your face). Public on the server, so the
 * person paying and the person paid see the same one. Looked up in batches of up to 50 addresses,
 * once per address per visit, and kept on this device so faces show at once next time.
 */
import { useSyncExternalStore } from 'react'
import { API_URL } from './api'

const KEY = 'klyro.avatars'
const isAddress = (s: string) => /^[GC][A-Z2-7]{55}$/.test(s)

const picked: Record<string, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
})()
const asked = new Set<string>()
const queue = new Set<string>()
const subs = new Set<() => void>()
let version = 0
let timer: ReturnType<typeof setTimeout> | null = null

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(picked))
  } catch {
    /* storage full or blocked: faces just load from the server */
  }
}
function changed() {
  version++
  save()
  subs.forEach((f) => f())
}

async function flush() {
  timer = null
  const all = [...queue]
  queue.clear()
  if (!API_URL) return
  for (let i = 0; i < all.length; i += 50) {
    const batch = all.slice(i, i + 50)
    try {
      const r = await fetch(`${API_URL.replace(/\/$/, '')}/v1/stellar/avatars?addresses=${batch.join(',')}`, { signal: AbortSignal.timeout(15_000) })
      if (!r.ok) throw new Error(String(r.status))
      const { avatars } = (await r.json()) as { avatars: Record<string, number> }
      let diff = false
      for (const a of batch) {
        const v = avatars[a] ?? 0
        if ((picked[a] ?? 0) !== v) {
          if (v) picked[a] = v
          else delete picked[a]
          diff = true
        }
      }
      if (diff) changed()
    } catch {
      for (const a of batch) asked.delete(a) // try again next time it is shown
    }
  }
}

function want(address: string) {
  if (asked.has(address)) return
  asked.add(address)
  queue.add(address)
  timer ??= setTimeout(flush, 60)
}

/** The variant `address` picked (0: the default face). Fetches it the first time it is asked for. */
export function useAvatarVariant(seed: string) {
  const address = isAddress(seed) ? seed : null
  useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => version,
  )
  if (!address) return 0
  want(address)
  return picked[address] ?? 0
}

/** After saving this wallet's own pick: show it everywhere at once. */
export function rememberAvatar(address: string, variant: number) {
  if (variant) picked[address] = variant
  else delete picked[address]
  asked.add(address)
  changed()
}

/** The seed that draws a face: the address alone is the default (variant 0). */
export const faceSeed = (seed: string, variant: number) => (variant ? `${seed}#${variant}` : seed)
