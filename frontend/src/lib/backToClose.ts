/**
 * Back closes what is on top. While a sheet or dialog is open it owns one history entry, so the phone's back
 * gesture (and predictive back on Android) closes it instead of leaving the page. Closing it any other way gives
 * the entry back, unless the person navigated somewhere from inside it.
 */
import { useEffect, useRef } from 'react'

export function useBackToClose(open: boolean, onClose: () => void) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const marker = Math.random().toString(36).slice(2)
    let pushed = false
    let viaBack = false
    const pop = () => {
      if (history.state?.sheet === marker) return
      viaBack = true
      close.current()
    }
    // Deferred, so a mount that is undone at once (React's dev double-run) never touches history.
    const t = setTimeout(() => {
      history.pushState({ ...history.state, sheet: marker }, '')
      pushed = true
      window.addEventListener('popstate', pop)
    })
    return () => {
      clearTimeout(t)
      window.removeEventListener('popstate', pop)
      if (pushed && !viaBack && history.state?.sheet === marker) history.back()
    }
  }, [open])
}
