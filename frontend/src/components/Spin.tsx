import { useRef } from 'react'
import { Loader2 } from 'lucide-react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'

gsap.registerPlugin(useGSAP)

/**
 * The "working on it" mark every process shares (signing, sending, preparing). It whirls in surges rather than turning at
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
  return <Loader2 ref={ref} aria-hidden className={className} />
}
