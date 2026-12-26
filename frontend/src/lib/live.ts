/**
 * Hears from the server the moment a balance changes on any chain, over one open connection while Klyro is on screen.
 * The balances themselves are read the usual way. While it is connected the pollers slow down; when it is not, they
 * carry on as before, so nothing depends on it.
 */
import { API_URL } from './api'
import { myAddress, stellarToken } from './stellar'

export type LiveChain = 'stellar' | 'sui' | 'evm' | 'solana'

/** The server says something at least every 25 seconds: longer than this and the connection is dead. */
const QUIET_MS = 60_000
/** How long a balance may go unread while connected: for what no chain announces, and for anything missed. */
export const LIVE_POLL = 60_000
/** A node can answer from just before the change it announced, so each change is read a second time. */
const AGAIN_MS = 5_000

const subs = new Set<(chain: LiveChain | null) => void>()
let on = false
let running = false
let abort: AbortController | null = null
let wake: (() => void) | null = null

export const liveOn = () => on

/** Calls `f` with the chain that changed, or null when anything may have (back after a lost connection). */
export function onLive(f: (chain: LiveChain | null) => void) {
  subs.add(f)
  void run()
  return () => {
    subs.delete(f)
    if (!subs.size) stop()
  }
}

const tell = (c: LiveChain | null) => subs.forEach((f) => f(c))
const again = new Map<LiveChain, ReturnType<typeof setTimeout>>()
function changed(c: LiveChain) {
  tell(c)
  clearTimeout(again.get(c))
  again.set(c, setTimeout(() => (again.delete(c), tell(c)), AGAIN_MS))
}

function stop() {
  abort?.abort()
  wake?.()
}
const pause = (ms: number) =>
  new Promise<void>((r) => {
    const t = setTimeout(r, ms)
    wake = () => (clearTimeout(t), r())
  })
const onVisibility = () => stop()

async function run() {
  if (running || !API_URL) return
  running = true
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', onVisibility)
  let fails = 0
  let before: string | null = null
  while (subs.size) {
    const wallet = myAddress()
    const token = stellarToken()
    // Hidden or signed out: wait to be woken (coming back to the tab re-reads every balance by itself).
    if (document.hidden || !wallet || !token) {
      before = null
      await pause(document.hidden ? 600_000 : 3_000)
      continue
    }
    const at = Date.now()
    try {
      await listen(wallet, token, before === wallet)
      before = wallet
    } catch {
      /* the pollers carry on; try again below */
    }
    on = false
    fails = Date.now() - at > QUIET_MS ? 0 : fails + 1
    if (subs.size && !document.hidden) await pause(Math.min(60_000, 1_000 * 2 ** fails) * (0.7 + Math.random() * 0.6))
  }
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('online', onVisibility)
  running = false
}

async function listen(wallet: string, token: string, back: boolean) {
  const ac = (abort = new AbortController())
  let quiet = setTimeout(() => ac.abort(), QUIET_MS)
  try {
    const res = await fetch(`${API_URL!.replace(/\/$/, '')}/v1/stellar/accounts/${wallet}/live`, { headers: { authorization: `Bearer ${token}` }, signal: ac.signal, cache: 'no-store' })
    if (!res.ok || !res.body) throw new Error(`live ${res.status}`)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      clearTimeout(quiet)
      quiet = setTimeout(() => ac.abort(), QUIET_MS)
      const parts = (buf + value).split('\n\n')
      buf = parts.pop()!
      for (const p of parts) {
        if (p.startsWith('event: ready')) {
          on = true
          if (back) tell(null)
        } else if (p.startsWith('event: change')) changed((JSON.parse(p.slice(p.indexOf('data: ') + 6)) as { chain: LiveChain }).chain)
      }
    }
  } finally {
    clearTimeout(quiet)
    on = false
  }
}
