import { AnimatePresence, motion } from 'motion/react'
import { WifiOff } from 'lucide-react'
import { useOnline } from '../lib/online'

/** A thin bar at the top while the device is offline. Payments are paused until it is back. */
export function OfflineBar() {
  const online = useOnline()
  return (
    <AnimatePresence initial={false}>
      {!online && (
        <motion.div
          role="status"
          aria-live="polite"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          className="sticky top-0 z-40 overflow-hidden bg-warn text-white"
        >
          <p className="flex items-center justify-center gap-2 px-4 py-1.5 text-xs font-medium">
            <WifiOff className="size-3.5" /> You're offline. Balances may be out of date, and payments wait until you're back.
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
