import { useEffect, useRef, type ReactNode } from 'react'
import { AnimatePresence, motion, useSpring } from 'motion/react'
import { setState, useStore } from '../lib/store'
import { cx } from './ui'

/**
 * Hide-balance toggle drawn as the keyhole's head: a round eye.
 * Open = balances visible (the pupil follows the pointer and it blinks).
 * Shut = a curved lid with lashes, balances masked.
 */
export function BalanceEye({ className = 'size-10' }: { className?: string; tone?: 'panel' | 'dark' }) {
  const hidden = useStore((s) => s.hideBalance)
  const ref = useRef<HTMLButtonElement>(null)
  const px = useSpring(0, { stiffness: 200, damping: 18 })
  const py = useSpring(0, { stiffness: 200, damping: 18 })
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const dx = e.clientX - (r.left + r.width / 2)
      const dy = e.clientY - (r.top + r.height / 2)
      const d = Math.hypot(dx, dy) || 1
      const k = Math.min(1, d / 300)
      px.set((dx / d) * 2.6 * k)
      py.set((dy / d) * 1.4 * k)
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [px, py])

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => setState((s) => ({ ...s, hideBalance: !s.hideBalance }))}
      aria-pressed={hidden}
      aria-label={hidden ? 'Show balances' : 'Hide balances'}
      title={hidden ? 'Show balances' : 'Hide balances'}
      className={cx('group grid shrink-0 place-items-center rounded-full border border-line bg-raise transition-[transform,border-color] hover:scale-105 hover:border-line-strong active:scale-95', className)}
    >
      <svg viewBox="0 0 24 24" className="size-[70%]" aria-hidden>
        <motion.g style={{ originX: '12px', originY: '12px' }} animate={{ scaleY: hidden ? 0.05 : 1 }} transition={{ type: 'spring', stiffness: 520, damping: 28 }}>
          <g className={cx('origin-[12px_12px]', !hidden && 'animate-blink')}>
            <path d="M2.5 12C7 5 17 5 21.5 12 17 19 7 19 2.5 12Z" fill="var(--k-accent)" />
            <motion.circle cx="12" cy="12" r="3.6" fill="var(--k-on-accent)" style={{ x: px, y: py }} />
            <motion.circle cx="13.3" cy="10.7" r="1" fill="#fff" style={{ x: px, y: py }} opacity="0.85" />
          </g>
        </motion.g>
        <motion.g initial={false} animate={{ opacity: hidden ? 1 : 0, y: hidden ? 0 : -3 }} transition={{ duration: 0.2, delay: hidden ? 0.08 : 0 }} stroke="var(--k-fg)" strokeWidth="1.9" strokeLinecap="round" fill="none">
          <path d="M3.5 11.5C7.5 16 16.5 16 20.5 11.5" />
          <path d="M7.4 14.6 6.3 16.6M12 15.6V17.8M16.6 14.6 17.7 16.6" />
        </motion.g>
      </svg>
    </button>
  )
}

/** Wraps any balance. When balances are hidden it shows dots instead. */
export function Money({ children, dots = '••••••', className }: { children: ReactNode; dots?: string; className?: string }) {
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
