/** Locks the wallet by itself: when the sign-in reaches its time limit, and after a while with no activity. Used by the app and the developer console. */
import { useEffect } from 'react'
import { toast } from '../components/Toast'
import { getState, lock, sessionExpired } from './store'

/** Locks when the sign-in reaches its time limit, even if the page is in use. */
export function useSessionExpiry(active: boolean) {
  useEffect(() => {
    if (!active) return
    const check = () => {
      const s = getState()
      if (s.account && !s.locked && sessionExpired(s)) {
        lock('auto')
        toast.info('Signed out for safety', `Your ${s.sessionMinutes >= 60 ? `${s.sessionMinutes / 60}-hour` : `${s.sessionMinutes}-minute`} sign-in ended. Unlock to keep going.`)
      }
    }
    check()
    const t = setInterval(check, 30_000)
    const vis = () => document.visibilityState === 'visible' && check()
    document.addEventListener('visibilitychange', vis)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [active])
}

/** Locks after `minutes` with no tap, key or scroll. */
export function useIdleLock(minutes: number, active: boolean) {
  useEffect(() => {
    if (!active) return
    let t = setTimeout(() => lock('auto'), minutes * 60_000)
    const reset = () => {
      clearTimeout(t)
      t = setTimeout(() => lock('auto'), minutes * 60_000)
    }
    const ev = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    ev.forEach((e) => window.addEventListener(e, reset, { passive: true }))
    return () => {
      clearTimeout(t)
      ev.forEach((e) => window.removeEventListener(e, reset))
    }
  }, [minutes, active])
}
