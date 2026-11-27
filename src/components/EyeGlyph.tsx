import { useEffect, useRef } from 'react'
import { motion, useSpring } from 'motion/react'

/**
 * The keyhole's round eye. Open: the pupil follows the pointer and it blinks.
 * Shut: a curved lid with lashes. Size it with the parent; it fills 70%.
 */
export function EyeGlyph({ shut }: { shut: boolean }) {
  const ref = useRef<SVGSVGElement>(null)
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
    <svg ref={ref} viewBox="0 0 24 24" className="size-[70%]" aria-hidden>
      <motion.g style={{ originX: '12px', originY: '12px' }} animate={{ scaleY: shut ? 0.05 : 1 }} transition={{ type: 'spring', stiffness: 520, damping: 28 }}>
        <g className={shut ? 'origin-[12px_12px]' : 'origin-[12px_12px] animate-blink'}>
          <path d="M2.5 12C7 5 17 5 21.5 12 17 19 7 19 2.5 12Z" fill="var(--k-accent)" />
          <motion.circle cx="12" cy="12" r="3.6" fill="var(--k-on-accent)" style={{ x: px, y: py }} />
          <motion.circle cx="13.3" cy="10.7" r="1" fill="#fff" style={{ x: px, y: py }} opacity="0.85" />
        </g>
      </motion.g>
      <motion.g initial={false} animate={{ opacity: shut ? 1 : 0, y: shut ? 0 : -3 }} transition={{ duration: 0.2, delay: shut ? 0.08 : 0 }} stroke="var(--k-fg)" strokeWidth="1.9" strokeLinecap="round" fill="none">
        <path d="M3.5 11.5C7.5 16 16.5 16 20.5 11.5" />
        <path d="M7.4 14.6 6.3 16.6M12 15.6V17.8M16.6 14.6 17.7 16.6" />
      </motion.g>
    </svg>
  )
}
