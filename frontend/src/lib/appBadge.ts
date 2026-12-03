/**
 * The number on the installed app's icon: payment requests waiting for you. Checked every
 * minute while the wallet is open and unlocked; cleared when it locks. Browsers without the
 * Badging API (and tabs that are not installed apps) ignore it.
 */
import { useEffect } from 'react'
import { stellar } from './stellar'
import { useStore } from './store'

type Badging = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }

export function setBadge(n: number) {
  const nav = navigator as Badging
  const p = n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.()
  p?.catch(() => {})
}

export function useAppBadge(active: boolean) {
  const address = useStore((s) => s.stellar?.address)
  useEffect(() => {
    if (!active || !address) return setBadge(0)
    let live = true
    const check = () =>
      stellar.asksIncoming(address).then(
        (r) => live && setBadge(r.items.length),
        () => {},
      )
    check()
    const t = setInterval(check, 60_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [active, address])
}
