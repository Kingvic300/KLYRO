import { useEffect, useLayoutEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Button } from './ui'

const DONE = 'klyro.tour.done'

export interface TourStep {
  /** Matches an element's data-tour attribute. */
  target: string
  title: string
  body: string
}

/**
 * A short first-run tour: dims the page, lights up one element at a time and explains it.
 * Shows once per device; Skip or finishing it marks it done. Steps whose element is missing are skipped.
 */
export function Tour({ steps, ready = true }: { steps: TourStep[]; ready?: boolean }) {
  const [i, setI] = useState<number | null>(null)
  const [box, setBox] = useState<DOMRect | null>(null)
  const live = steps.filter((s) => typeof document !== 'undefined' && document.querySelector(`[data-tour="${s.target}"]`))

  useEffect(() => {
    if (!ready || localStorage.getItem(DONE)) return
    const t = setTimeout(() => setI(0), 900)
    return () => clearTimeout(t)
  }, [ready])

  const step = i !== null ? live[i] : undefined
  useLayoutEffect(() => {
    if (!step) return
    const el = document.querySelector(`[data-tour="${step.target}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const measure = () => setBox(el.getBoundingClientRect())
    measure()
    const t = setTimeout(measure, 350)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      clearTimeout(t)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [step])

  const finish = () => {
    localStorage.setItem(DONE, '1')
    setI(null)
  }
  useEffect(() => {
    if (!step) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && finish()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [step])

  if (!step || !box || i === null) return null
  const pad = 8
  const below = box.bottom + 180 < innerHeight
  const left = Math.min(Math.max(12, box.left + box.width / 2 - 150), innerWidth - 312)
  return (
    <AnimatePresence>
      <motion.div key="tour" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[70]" role="dialog" aria-modal aria-label="Quick tour">
        {/* The light: a rounded hole in a dark overlay, made with one huge shadow. */}
        <motion.div
          aria-hidden
          className="pointer-events-none absolute rounded-2xl shadow-[0_0_0_9999px_rgb(10_10_14/0.62)] ring-2 ring-acid"
          animate={{ top: box.top - pad, left: box.left - pad, width: box.width + pad * 2, height: box.height + pad * 2 }}
          transition={{ type: 'spring', stiffness: 320, damping: 32 }}
        />
        <motion.div
          key={i}
          initial={{ opacity: 0, y: below ? -6 : 6 }}
          animate={{ opacity: 1, y: 0 }}
          className="card absolute w-[300px] p-4"
          style={below ? { top: box.bottom + pad + 12, left } : { top: box.top - pad - 12, left, transform: 'translateY(-100%)' }}
        >
          <p className="text-xs font-medium text-faint">
            {i + 1} of {live.length}
          </p>
          <p className="mt-1 font-display text-lg font-semibold">{step.title}</p>
          <p className="mt-1 text-sm text-dim">{step.body}</p>
          <div className="mt-4 flex items-center justify-between">
            <button onClick={finish} className="text-sm text-dim hover:text-fg">
              Skip
            </button>
            <Button variant="primary" className="h-9" autoFocus onClick={() => (i + 1 < live.length ? setI(i + 1) : finish())}>
              {i + 1 < live.length ? 'Next' : 'Got it'}
            </Button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  )
}
