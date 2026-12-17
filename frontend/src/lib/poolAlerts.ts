/**
 * "Tell me if the money behind this token drains": alerts kept on this device, like rate alerts.
 * While the app is open each pool is checked every five minutes; an alert fires once.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from '../components/Toast'
import { haptic } from './haptic'
import { market } from './stellar'

export interface PoolAlert {
  mint: string
  symbol: string
  /** Pooled dollars when the alert was set. */
  from: number
  firedAt?: number
}

/** How much of the pooled money must leave before we speak up. */
export const DROP = 0.3
export const dropped = (from: number, now: number) => from > 0 && now <= from * (1 - DROP)

const KEY = 'klyro.poolAlerts'
const listeners = new Set<() => void>()
let alerts: PoolAlert[] = read()

function read(): PoolAlert[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}
function save(next: PoolAlert[]) {
  alerts = next
  localStorage.setItem(KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}

export const usePoolAlerts = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => alerts,
  )

export const addPoolAlert = (mint: string, symbol: string, from: number) => save([{ mint, symbol, from }, ...alerts.filter((a) => a.mint !== mint)].slice(0, 20))
export const removePoolAlert = (mint: string) => save(alerts.filter((a) => a.mint !== mint))

/** Checks pooled money against open alerts. Runs from the app shell. */
export function usePoolAlertWatcher(active: boolean) {
  useEffect(() => {
    if (!active) return
    const check = async () => {
      for (const a of alerts.filter((x) => !x.firedAt)) {
        // The pooled figure does not depend on the amount asked about.
        const c = await market.sellCheck(a.mint, 1).catch(() => null)
        // Removed or re-set while we were asking: leave it alone. A zero is missing data, not a drained pool.
        if (!c || !(c.liquidityUsd > 0) || !alerts.includes(a) || !dropped(a.from, c.liquidityUsd)) continue
        save(alerts.map((x) => (x === a ? { ...x, firedAt: Date.now() } : x)))
        const title = `${a.symbol}: money behind it is draining`
        const body = `Down ${Math.round((1 - c.liquidityUsd / a.from) * 100)}% since you asked. Check what you could still sell it for.`
        haptic('warn')
        if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body, tag: `pool-${a.mint}`, icon: '/logo/logo-192.png' })
        else toast.info(title, body)
      }
    }
    check()
    const t = setInterval(check, 5 * 60_000)
    return () => clearInterval(t)
  }, [active])
}
