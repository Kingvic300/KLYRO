/**
 * The orange stroke behind a name on public pages. Scrolling draws it: it crosses the name on the way in and uncrosses it
 * on the way out, in both directions. People who asked for less motion see it fully drawn.
 */
import { useRef, type ReactNode } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { cx } from './ui'

gsap.registerPlugin(useGSAP)

/** `wrap` is for names that can run over several lines: the stroke then follows the text from line to line. */
export function Stroke({ children, wrap, className }: { children: ReactNode; wrap?: boolean; className?: string }) {
  const root = useRef<HTMLSpanElement>(null)
  const bar = useRef<HTMLSpanElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const el = root.current!
        const s = { on: 0, off: 0 }
        const draw = () => {
          if (wrap) gsap.set(el, { backgroundSize: `${Math.max(0, s.on - s.off) * 100}% 0.36em`, backgroundPosition: `${s.off ? 100 : 0}% 78%` })
          else gsap.set(bar.current, { clipPath: `inset(0% ${(1 - s.on) * 100}% 0% ${s.off * 100}%)` })
        }
        draw()
        const on = gsap.quickTo(s, 'on', { duration: 0.45, ease: 'power3.out', onUpdate: draw })
        const off = gsap.quickTo(s, 'off', { duration: 0.45, ease: 'power3.out', onUpdate: draw })
        const part = gsap.utils.clamp(0, 1)
        // Measured fresh each time, so text that reflows or arrives late cannot leave a stroke half drawn.
        const follow = () => {
          const vh = innerHeight
          const y = scrollY
          const left = document.documentElement.scrollHeight - vh - y
          const top = el.getBoundingClientRect().top
          // A name on the first screen draws on arrival. One too near the end to climb the page finishes at the end.
          const first = top + y < vh * 0.94
          const last = top - left > vh * 0.62
          on(first ? 1 : part(last ? 1 - left / (vh * 0.3) : (vh * 0.94 - top) / (vh * 0.32)))
          off(Math.min(part((vh * 0.3 - top) / (vh * 0.18)), part(y / 120)))
        }
        follow()
        const size = new ResizeObserver(follow)
        size.observe(document.body)
        addEventListener('scroll', follow, { passive: true })
        return () => {
          size.disconnect()
          removeEventListener('scroll', follow)
        }
      })
    },
    { scope: root },
  )
  if (wrap)
    return (
      <span ref={root} className={className} style={{ backgroundImage: 'linear-gradient(var(--color-acid), var(--color-acid))', backgroundRepeat: 'no-repeat', backgroundSize: '100% 0.36em', backgroundPosition: '0% 78%' }}>
        {children}
      </span>
    )
  return (
    <span ref={root} className={cx('relative inline-block w-fit', className)}>
      <span ref={bar} aria-hidden className="absolute inset-x-[-0.1em] bottom-[0.1em] h-[0.38em] -rotate-1 rounded-sm bg-acid" />
      <span className="relative">{children}</span>
    </span>
  )
}
