/** The full-screen "it worked" moment: a check that draws itself, the amount, who or where it went. */
import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import { ReceiptText } from 'lucide-react'
import { Avatar, haptic } from './Pro'
import { Button } from './ui'

export interface SuccessChip {
  /** "To" or "From". */
  label: string
  name: string
  /** A second line, e.g. "OPay ••2521". */
  sub?: string
  /** A wallet address: shows its face. */
  seed?: string
  /** Shown instead of a face (a bank, naira). */
  icon?: ReactNode
}

/** `failed`: the payment went through but what it paid for did not (a refunded cash-out): a cross, not a check. */
export function SuccessScreen({ verb, big, sub, chip, footer, receiptHash, failed, onDone }: { verb: string; big: ReactNode; sub?: string; chip?: SuccessChip; footer?: string; receiptHash?: string; failed?: boolean; onDone: () => void }) {
  useEffect(() => haptic(failed ? 'warn' : 'success'), [failed])
  const tone = failed ? 'var(--color-bad)' : 'var(--color-mint, #34d399)'
  useEffect(() => {
    const k = (e: KeyboardEvent) => (e.key === 'Escape' || e.key === 'Enter') && onDone()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onDone])
  return (
    <motion.div role="dialog" aria-modal="true" aria-label={verb} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="theme-dark fixed inset-0 z-[70] flex flex-col items-center justify-center bg-panel px-6 text-center text-fg">
      <div aria-hidden className={`pointer-events-none absolute top-1/4 left-1/2 size-96 -translate-x-1/2 rounded-full blur-3xl ${failed ? 'bg-bad/15' : 'bg-mint/15'}`} />
      <motion.svg viewBox="0 0 96 96" className="relative size-24" initial={{ scale: 0.6 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 16 }}>
        <motion.circle cx="48" cy="48" r="44" fill="none" stroke={tone} strokeWidth="5" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.5, ease: 'easeOut' }} />
        <motion.path d={failed ? 'M34 34l28 28M62 34L34 62' : 'M30 50l12 12 25-27'} fill="none" stroke={tone} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.4, duration: 0.35, ease: 'easeOut' }} />
      </motion.svg>
      <motion.p initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.5 }} className="mt-6 text-sm text-dim">
        {verb}
      </motion.p>
      <motion.p initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.55 }} className="font-display text-5xl font-semibold tracking-tight tabular-nums">
        {big}
      </motion.p>
      {sub && <p className="mt-1 text-sm text-dim tabular-nums">{sub}</p>}
      {chip && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.7 }} className="mt-8 flex max-w-full items-center gap-3 rounded-full bg-raise py-2 pr-5 pl-2">
          {chip.icon ? <span className="grid size-9 shrink-0 place-items-center rounded-full bg-line text-fg">{chip.icon}</span> : <Avatar seed={chip.seed ?? chip.name} name={chip.name} size={36} />}
          <span className="min-w-0 text-left text-sm">
            <span className="block text-xs text-dim">{chip.label}</span>
            <span className="block truncate font-medium">{chip.name}</span>
            {chip.sub && <span className="block truncate text-xs text-dim">{chip.sub}</span>}
          </span>
        </motion.div>
      )}
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.85 }} className="mt-10 flex w-full max-w-xs flex-col gap-2">
        <Button variant="primary" className="h-12 text-base" onClick={onDone} autoFocus>
          Done
        </Button>
        {receiptHash && (
          <Link to={`/receipt/${receiptHash}`} onClick={onDone} className="flex h-12 items-center justify-center gap-2 rounded-full bg-raise text-sm font-medium hover:bg-line">
            <ReceiptText className="size-4" /> Share receipt
          </Link>
        )}
      </motion.div>
      {footer && <p className="absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] px-6 text-xs text-faint">{footer}</p>}
    </motion.div>
  )
}
