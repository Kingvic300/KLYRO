/**
 * "Tell me when the dollar reaches ₦X": alerts kept on this device. While the app is open the
 * rate is checked every five minutes; an alert fires once, as a notification and in the inbox.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from '../components/Toast'
import { haptic } from './haptic'
import { loadNgn } from './worth'
import { ngnWhole } from './format'

export interface RateAlert {
  id: string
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

export function addRateAlert(target: number, current: number) {
  save([{ id: crypto.randomUUID().slice(0, 8), dir: (target >= current ? 'up' : 'down') as RateAlert['dir'], target, createdAt: Date.now() }, ...alerts].slice(0, 20))
}
export const removeRateAlert = (id: string) => save(alerts.filter((a) => a.id !== id))

export const alertText = (a: RateAlert) => `$1 ${a.dir === 'up' ? 'reached' : 'fell to'} ${ngnWhole(a.firedRate ?? a.target)}`

/** Checks the rate against open alerts. Runs from the app shell. */
export function useRateAlertWatcher(active: boolean) {
  useEffect(() => {
    if (!active) return
    const check = async () => {
      const open = alerts.filter((a) => !a.firedAt)
      if (!open.length) return
      let rate: number
      try {
        rate = (await loadNgn()).rate
      } catch {
        return
      }
      const hit = open.filter((a) => (a.dir === 'up' ? rate >= a.target : rate <= a.target))
      if (!hit.length) return
      save(alerts.map((a) => (hit.some((h) => h.id === a.id) ? { ...a, firedAt: Date.now(), firedRate: rate } : a)))
      for (const a of hit) {
        const title = `Dollar rate alert: $1 = ${ngnWhole(rate)}`
        const body = `You asked to know when it ${a.dir === 'up' ? 'reached' : 'fell to'} ${ngnWhole(a.target)}.`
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
