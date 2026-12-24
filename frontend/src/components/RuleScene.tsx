/** Small drawings that act out each account rule once as it scrolls in, and again when pointed at. Still, they show the result. */
import { useRef } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useGSAP } from '@gsap/react'

gsap.registerPlugin(useGSAP, ScrollTrigger)

export type Rule = 'limits' | 'approved' | 'lock' | 'lookalike' | 'alerts'

const ART: Record<Rule, React.ReactNode> = {
  // A payment fills up to the limit and stops.
  limits: (
    <>
      <rect x="4" y="16" width="64" height="8" rx="4" className="fill-raise" />
      <rect data-a x="4" y="16" width="44" height="8" rx="4" className="fill-acid" />
      <rect data-b x="48" y="8" width="3" height="24" rx="1.5" className="fill-fg" />
    </>
  ),
  // The approved one goes through the gate. The other is turned back.
  approved: (
    <>
      <path d="M40 4v9M40 27v9" className="stroke-fg" strokeWidth="3" strokeLinecap="round" />
      <circle data-a cx="60" cy="20" r="6" className="fill-acid" />
      <circle data-b cx="20" cy="20" r="4.5" fill="none" className="stroke-dim" strokeWidth="3" />
    </>
  ),
  lock: (
    <>
      <path data-a d="M28 20v-6a8 8 0 0 1 16 0v6" fill="none" className="stroke-fg" strokeWidth="3" strokeLinecap="round" />
      <rect data-b x="23" y="18" width="26" height="18" rx="4" className="fill-acid" />
    </>
  ),
  // Two addresses: the same ends, a different middle.
  lookalike: (
    <>
      {[0, 1].map((r) => (
        <g key={r}>
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <rect key={i} data-a={r && i > 1 && i < 5 ? undefined : ''} data-b={r && i > 1 && i < 5 ? '' : undefined} x={4 + i * 9.4} y={r ? 23 : 9} width="7" height="8" rx="2" className={r && i > 1 && i < 5 ? 'fill-acid' : 'fill-dim'} />
          ))}
        </g>
      ))}
    </>
  ),
  alerts: (
    <>
      <path data-a d="M26 28c3-3 3-6 3-11a7 7 0 0 1 14 0c0 5 0 8 3 11zM33.5 32.5a3 3 0 0 0 5 0" fill="none" className="stroke-fg" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <circle data-b cx="45" cy="10" r="5" className="fill-acid" />
    </>
  ),
}

function play(rule: Rule, a: Element[], b: Element[]) {
  const tl = gsap.timeline({ paused: true })
  if (rule === 'limits')
    return tl
      .fromTo(a, { attr: { width: 8 } }, { attr: { width: 44 }, duration: 0.7, ease: 'power2.in' })
      .fromTo(b, { x: 0 }, { x: 4, duration: 0.07, yoyo: true, repeat: 3, ease: 'power1.inOut' })
  if (rule === 'approved')
    return tl
      .fromTo(a, { x: -52 }, { x: 0, duration: 0.8, ease: 'power2.inOut' })
      .fromTo(b, { x: -14, opacity: 0 }, { x: 11, opacity: 1, duration: 0.45, ease: 'power2.in' }, 0.65)
      .to(b, { x: 0, duration: 0.7, ease: 'elastic.out(1,0.5)' })
  if (rule === 'lock')
    return tl
      .fromTo(a, { y: -5, rotation: 24, svgOrigin: '44 20' }, { y: -5, rotation: 0, duration: 0.45, ease: 'power2.inOut' })
      .to(a, { y: 0, duration: 0.14, ease: 'power3.in' })
      .fromTo(b, { y: 0 }, { y: 2, duration: 0.08, yoyo: true, repeat: 1 })
  if (rule === 'lookalike')
    return tl
      .fromTo(a, { opacity: 0 }, { opacity: 1, duration: 0.2, stagger: 0.035 })
      .fromTo(b, { opacity: 0, scale: 0.3, transformOrigin: '50% 50%' }, { opacity: 1, scale: 1, duration: 0.45, stagger: 0.09, ease: 'back.out(2.5)' })
  return tl
    .fromTo(a, { rotation: 0, svgOrigin: '36 8' }, { keyframes: { rotation: [0, 16, -13, 9, -6, 3, 0] }, duration: 1 })
    .fromTo(b, { scale: 0, transformOrigin: '50% 50%' }, { scale: 1, duration: 0.4, ease: 'back.out(3)' }, 0.15)
}

export function RuleScene({ rule }: { rule: Rule }) {
  const ref = useRef<SVGSVGElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const svg = ref.current!
        const tl = play(rule, [...svg.querySelectorAll('[data-a]')], [...svg.querySelectorAll('[data-b]')])
        ScrollTrigger.create({ trigger: svg, start: 'clamp(top 80%)', once: true, onEnter: () => void tl.play() })
        const row = svg.closest('[data-rule]') ?? svg
        const again = () => void (tl.isActive() || tl.restart())
        row.addEventListener('pointerenter', again)
        return () => row.removeEventListener('pointerenter', again)
      })
    },
    { scope: ref },
  )
  return <svg ref={ref} viewBox="0 0 72 40" className="h-10 w-18 shrink-0 overflow-visible" aria-hidden>{ART[rule]}</svg>
}
