/**
 * "Money received" alerts. While the app is open, checks for new payments into the wallet when the server
 * says the balance changed, and every 30 seconds (only while the tab is visible, or for a system notification if the user allowed
 * them). The first check only remembers what is already there, so old payments never alert.
 */
import { useEffect } from 'react'
import { toast } from '../components/Toast'
import { haptic } from './haptic'
import { onLive } from './live'
import { nameFor } from './payees'
import { stellar } from './stellar'
import { useStore } from './store'

const SEEN = (a: string) => `klyro.seenIn.${a}`
const EVERY = 30_000

export const alertsAllowed = () => typeof Notification !== 'undefined' && Notification.permission === 'granted'

export function useIncomingAlerts(active: boolean) {
  const address = useStore((s) => s.stellar?.address)
  useEffect(() => {
    if (!active || !address) return
    let live = true
    const check = async () => {
      if (document.hidden && !alertsAllowed()) return
      let items
      try {
        items = (await stellar.incoming(address)).items
      } catch {
        return
      }
      if (!live) return
      const raw = localStorage.getItem(SEEN(address))
      const seen = new Set<string>(raw ? JSON.parse(raw) : [])
      const ids = items.map((i) => `${i.tx}:${i.from}:${i.amount}`)
      if (raw) {
        for (const [n, i] of items.entries()) {
          if (seen.has(ids[n])) continue
          const amount = i.amount.replace(/\.?0+$/, '')
          // Deposits arrive from Klyro's forwarding account, so only a saved name is worth showing.
          const from = nameFor(i.from)
          const body = from ? `From ${from}` : 'See History on Home for details.'
          if (document.hidden && alertsAllowed()) new Notification(`Received ${amount} ${i.asset}`, { body, tag: i.tx, icon: '/logo/logo-192.png' })
          else (haptic('success'), toast.success(`Received ${amount} ${i.asset}`, body))
        }
      }
      localStorage.setItem(SEEN(address), JSON.stringify(ids.slice(0, 200)))
    }
    check()
    const t = setInterval(check, EVERY)
    const off = onLive((chain) => chain === 'stellar' && void check())
    return () => {
      live = false
      clearInterval(t)
      off()
    }
  }, [active, address])
}
