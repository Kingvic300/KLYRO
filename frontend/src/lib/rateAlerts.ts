/**
 * "Tell me when the dollar reaches ₦X": alerts kept on this device. While the app is open the
 * rate is checked every five minutes; an alert fires once, as a notification and in the inbox.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from '../components/Toast'
import { haptic } from './haptic'
import { loadNgn, loadPrices } from './worth'
import { COINGECKO } from './stellar'
import { ngn, ngnWhole } from './format'

export interface RateAlert {
  id: string
  /** The coin watched; alerts saved before coins had a choice are dollar alerts. */
  symbol?: string
  /** Fire when the rate goes at or above (up) or at or below (down) the target. */
  dir: 'up' | 'down'
  target: number
  createdAt: number
  firedAt?: number
  firedRate?: number
}

const KEY = 'klyro.rateAlerts'
const listeners = new Set<() => void>()
let alerts: RateAlert[] = read()

function read(): RateAlert[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}
function save(next: RateAlert[]) {
  alerts = next
  localStorage.setItem(KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}

export const useRateAlerts = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => alerts,
  )

/** "$1" for the dollar, "1 SUI" for anything else. */
export const unit = (symbol = 'USDC') => (symbol === 'USDC' ? '$1' : `1 ${symbol}`)
/** Kobo matter for coins worth little. */
export const naira = (n: number) => (n < 1000 ? ngn(n) : ngnWhole(n))

/** The naira price of one of each coin. */
export async function nairaPrices(symbols: string[]): Promise<Record<string, number>> {
  const [{ rate }, usd] = await Promise.all([loadNgn(), loadPrices(symbols.map((s) => COINGECKO[s]!))])
  return Object.fromEntries(symbols.flatMap((s) => {
    const p = s === 'USDC' ? 1 : usd[COINGECKO[s]!]?.usd
    return p ? [[s, p * rate]] : []
  }))
}

export function addRateAlert(target: number, current: number, symbol = 'USDC') {
  save([{ id: crypto.randomUUID().slice(0, 8), dir: (target >= current ? 'up' : 'down') as RateAlert['dir'], target, symbol, createdAt: Date.now() }, ...alerts].slice(0, 20))
}
export const removeRateAlert = (id: string) => save(alerts.filter((a) => a.id !== id))

export const alertText = (a: RateAlert) => `${unit(a.symbol)} ${a.dir === 'up' ? 'reached' : 'fell to'} ${naira(a.firedRate ?? a.target)}`

/** Checks the rate against open alerts. Runs from the app shell. */
export function useRateAlertWatcher(active: boolean) {
  useEffect(() => {
    if (!active) return
    const check = async () => {
      const open = alerts.filter((a) => !a.firedAt)
      if (!open.length) return
      let now: Record<string, number>
      try {
        now = await nairaPrices([...new Set(open.map((a) => a.symbol ?? 'USDC'))])
      } catch {
        return
      }
      const price = (a: RateAlert) => now[a.symbol ?? 'USDC']
      const hit = open.filter((a) => price(a) !== undefined && (a.dir === 'up' ? price(a)! >= a.target : price(a)! <= a.target))
      if (!hit.length) return
      save(alerts.map((a) => (hit.some((h) => h.id === a.id) ? { ...a, firedAt: Date.now(), firedRate: price(a) } : a)))
      for (const a of hit) {
        const title = `Rate alert: ${unit(a.symbol)} = ${naira(price(a)!)}`
        const body = `You asked to know when it ${a.dir === 'up' ? 'reached' : 'fell to'} ${naira(a.target)}.`
        haptic('success')
        if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body, tag: `rate-${a.id}`, icon: '/logo/logo-192.png' })
        else toast.info(title, body)
      }
    }
    check()
    const t = setInterval(check, 5 * 60_000)
    return () => clearInterval(t)
  }, [active])
}
