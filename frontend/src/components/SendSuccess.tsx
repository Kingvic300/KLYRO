import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion, useReducedMotion } from 'motion/react'
import { haptic } from '../lib/haptic'
import { successSound } from '../lib/successSound'
import { ease } from './ui'

/**
 * Full-screen "sent" moment after a payment: a circle grows, the tick draws itself, the phone
 * buzzes once, then the amount and what to do next (receipt, pay again) slide in. `chime` plays the
 * success sound: only where no SuccessScreen came first, so one payment sounds once.
 */
export function SendSuccess({ title, detail, chime, children }: { title: ReactNode; detail?: ReactNode; chime?: boolean; children?: ReactNode }) {
  const still = useReducedMotion()
  useEffect(() => {
    haptic('success')
    if (chime) successSound()
  }, [chime])
  const t = (delay: number) => (still ? { duration: 0 } : { delay, duration: 0.45, ease })
  return (
    <motion.div
      role="status"
      aria-live="assertive"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-y-auto bg-ink px-6 py-10 text-center"
    >
      <div className="relative grid size-28 place-items-center">
        <motion.span
          aria-hidden
          className="absolute inset-0 rounded-full bg-mint/15"
          initial={{ scale: still ? 1 : 0.2, opacity: 0 }}
          animate={{ scale: [null, 1.15, 1], opacity: 1 }}
          transition={still ? { duration: 0 } : { duration: 0.6, ease }}
        />
        <motion.span
          aria-hidden
          className="absolute inset-3 rounded-full bg-mint shadow-[0_18px_40px_-14px] shadow-mint/70"
          initial={{ scale: still ? 1 : 0 }}
          animate={{ scale: 1 }}
          transition={still ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 22, delay: 0.08 }}
        />
        <svg viewBox="0 0 52 52" className="relative size-12 text-white" aria-hidden fill="none" stroke="currentColor" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round">
          <motion.path d="M14 27l8 8 16-18" initial={{ pathLength: still ? 1 : 0 }} animate={{ pathLength: 1 }} transition={still ? { duration: 0 } : { delay: 0.3, duration: 0.4, ease: 'easeOut' }} />
        </svg>
      </div>
      <motion.p initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={t(0.45)} className="mt-6 font-display text-3xl font-semibold tracking-tight">
        {title}
      </motion.p>
      {detail && (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={t(0.55)} className="mt-1.5 text-sm text-dim">
          {detail}
        </motion.div>
      )}
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={t(0.75)} className="mt-6 flex w-full max-w-xs flex-col items-center gap-3">
        {children}
        <Link to="/app" className="px-4 py-2 text-sm font-medium text-dim hover:text-fg">
          Back to Home
        </Link>
      </motion.div>
    </motion.div>
  )
}
