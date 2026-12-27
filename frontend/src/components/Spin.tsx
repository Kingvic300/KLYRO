import { useRef } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'

gsap.registerPlugin(useGSAP)

/**
 * The "working on it" mark every process shares (signing, sending, preparing): a faint ring with a bright arc. A button that holds one keeps its
 * full colour and gets a slow sheen (index.css), so it reads as busy, not switched off. It whirls in surges rather than turning at
 * a constant speed, so it reads as alive. With reduced motion it only breathes.
 */
export function Spin({ className }: { className?: string }) {
  const ref = useRef<SVGSVGElement>(null)
  useGSAP(
    () => {
      const mm = gsap.matchMedia()
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.to(ref.current, { rotation: '+=360', duration: 0.85, ease: 'power2.inOut', repeat: -1, repeatDelay: 0.05, transformOrigin: '50% 50%' })
      })
      mm.add('(prefers-reduced-motion: reduce)', () => {
        gsap.to(ref.current, { opacity: 0.35, duration: 0.8, ease: 'sine.inOut', repeat: -1, yoyo: true })
      })
    },
    { scope: ref },
  )
  return (
    <svg ref={ref} aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" className={`k-spin ${className ?? ''}`}>
      <circle cx="12" cy="12" r="9" opacity={0.25} />
      <path d="M12 3a9 9 0 0 1 9 9" />
    </svg>
  )
}

/** What a button says while it works: the ring, then the words. */
export const Busy = ({ children }: { children: string }) => (
  <>
    <Spin className="size-4" /> {children}
  </>
)
