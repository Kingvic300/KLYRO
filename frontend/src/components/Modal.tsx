import { useEffect, useState, type ReactNode } from 'react'
import { useBackToClose } from '../lib/backToClose'
import { motion, useReducedMotion } from 'motion/react'
import { X } from 'lucide-react'
import { haptic } from './Pro'

const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches

/**
 * A dialog that is only as tall as what it holds: centred and springing in on larger screens,
 * a bottom sheet on phones that you can swipe down to close. Esc, the backdrop and × close it.
 * Render it inside <AnimatePresence> so it animates out.
 */
export function Modal({ title, sub, icon, onClose, children, wide }: { title: string; sub?: ReactNode; icon?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const [phone] = useState(isPhone)
  const still = useReducedMotion()
  useBackToClose(true, onClose)
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', k)
      document.body.style.overflow = prev
    }
  }, [onClose])
  const motionProps = still
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : phone
      ? { initial: { y: '100%' }, animate: { y: 0 }, exit: { y: '100%' } }
      : { initial: { opacity: 0, scale: 0.94, y: 16 }, animate: { opacity: 1, scale: 1, y: 0 }, exit: { opacity: 0, scale: 0.96, y: 8 } }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="absolute inset-0 scrim" />
      <motion.div
        role="dialog"
        aria-modal
        aria-label={title}
        {...motionProps}
        transition={{ type: 'spring', stiffness: 420, damping: 36 }}
        drag={phone ? 'y' : false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.6 }}
        onDragEnd={(_, i) => i.offset.y > 100 && (haptic(), onClose())}
        className={`relative flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-[28px] glass glass-thick text-fg sm:rounded-[28px] ${wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'}`}
      >
        <span aria-hidden className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-line-strong sm:hidden" />
        <header className="flex shrink-0 items-start gap-3 px-6 pt-5 pb-2 sm:pt-6">
          {icon && <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-acid/20 text-acid-ink [&_svg]:size-5">{icon}</span>}
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-xl font-semibold tracking-tight">{title}</h2>
            {sub && <p className="mt-0.5 text-sm text-dim">{sub}</p>}
          </div>
          <button onClick={onClose} className="-mt-1 -mr-2 grid size-9 shrink-0 place-items-center rounded-full text-dim transition-colors hover:bg-raise hover:text-fg" aria-label="Close">
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(0.5rem,env(safe-area-inset-bottom))]">{children}</div>
      </motion.div>
    </div>
  )
}
