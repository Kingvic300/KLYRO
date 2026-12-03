import type { ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Eye, EyeOff } from 'lucide-react'
import { setState, useStore } from '../lib/store'
import { cx } from './ui'

/** Hide-balance toggle. Shows the action it will take: eye-slash hides, eye shows. */
export function BalanceEye({ className = 'size-10' }: { className?: string; tone?: 'panel' | 'dark' }) {
  const hidden = useStore((s) => s.hideBalance)
  const Icon = hidden ? Eye : EyeOff
  return (
    <button
      type="button"
      onClick={() => setState((s) => ({ ...s, hideBalance: !s.hideBalance }))}
      aria-pressed={hidden}
      aria-label={hidden ? 'Show balances' : 'Hide balances'}
      title={hidden ? 'Show balances' : 'Hide balances'}
      className={cx('grid shrink-0 place-items-center rounded-full border border-line bg-raise text-dim transition-[color,border-color] hover:border-line-strong hover:text-fg', className)}
    >
      <Icon className="size-[45%]" strokeWidth={1.7} />
    </button>
  )
}

/** Wraps any balance. When balances are hidden it shows dots instead. */
export function Money({ children, dots = '••••••', className }: { children: ReactNode; dots?: ReactNode; className?: string }) {
  const hidden = useStore((s) => s.hideBalance)
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={hidden ? 'h' : 'v'}
        initial={{ opacity: 0, filter: 'blur(6px)' }}
        animate={{ opacity: 1, filter: 'blur(0px)' }}
        exit={{ opacity: 0, filter: 'blur(6px)' }}
        transition={{ duration: 0.18 }}
        className={cx('inline-block', className)}
      >
        {hidden ? <span aria-label="Hidden">{dots}</span> : children}
      </motion.span>
    </AnimatePresence>
  )
}
