/**
 * The opening of a public page: a headline and a big drawing. On a large screen, scrolling dives into the drawing the way
 * the home page goes through its keyhole, and the next section comes up on the other side. Smaller screens and people who asked for less
 * motion get the same opening without the dive.
 */
import { useRef, type ReactNode } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { useGSAP } from '@gsap/react'
import { PageArt, type Art } from './PageArt'
import { cx } from './ui'

gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText)

/** The same condition as .dive in index.css, which makes the room to scroll. */
const DIVE = '(min-width: 1024px) and (min-height: 600px) and (prefers-reduced-motion: no-preference)'

/** Where each drawing is entered, as a share of its box, and how far in it has to go to fill the screen. */
const INTO: Record<Exclude<Art, 'code'>, { x: number; y: number; scale: number }> = {
  link: { x: 0.7625, y: 0.436, scale: 16 },
  lock: { x: 0.5, y: 0.691, scale: 30 },
  lens: { x: 0.5947, y: 0.506, scale: 13 },
}

/** The drawing is laid out this many times larger and shown scaled down, so the zoom moves one ready picture. */
const DETAIL = 2.5

export function PageHero({ art, address, title, children, over }: { art: Exclude<Art, 'code'>; address?: string; title: string; children: ReactNode; /** The next section slides over the drawing, not behind it. */ over?: boolean }) {
  const root = useRef<HTMLElement>(null)
  useGSAP(
    () => {
      const mm = gsap.matchMedia()
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        const split = SplitText.create('[data-title]', { type: 'words' })
        gsap.from(split.words, { yPercent: 60, opacity: 0, duration: 0.8, stagger: 0.07, ease: 'expo.out', onComplete: () => split.revert() })
        gsap.from('[data-rest] > *', { y: 20, opacity: 0, duration: 0.7, stagger: 0.08, delay: 0.2, ease: 'expo.out', clearProps: 'opacity,transform' })
      })
      mm.add(DIVE, () => {
        const stage = root.current!.firstElementChild as HTMLElement
        const box = stage.querySelector<HTMLElement>('[data-box]')!
        const to = INTO[art]
        const origin = `${to.x * 100}% ${to.y * 100}%`
        const zoom = stage.querySelector<HTMLElement>('[data-zoom]')!
        gsap.set(box, { position: 'relative', height: box.offsetWidth * (zoom.offsetHeight / zoom.offsetWidth) })
        const height = box.offsetHeight / box.offsetWidth
        gsap.set(box, { height: 'auto', aspectRatio: String(1 / height) })
        // Placed so that the way in sits exactly where it would at normal size.
        gsap.set(zoom, { position: 'absolute', width: `${DETAIL * 100}%`, left: `${to.x * (1 - DETAIL) * 100}%`, top: `${to.y * (1 - DETAIL) * 100}%`, scale: 1 / DETAIL, transformOrigin: origin })
        // From where the way in rests to the middle of the screen.
        const shift = (axis: 'x' | 'y') => () => {
          const s = stage.getBoundingClientRect()
          const b = box.getBoundingClientRect()
          return axis === 'x' ? s.left + s.width / 2 - (b.left + b.width * to.x) : s.top + s.height / 2 - (b.top + b.height * to.y)
        }
        gsap
          .timeline({ defaults: { ease: 'none' }, scrollTrigger: { trigger: root.current, start: 'top top', end: 'bottom bottom', scrub: 0.9, invalidateOnRefresh: true, onUpdate: (t) => {
            const diving = String(t.progress > 0.005 && t.progress < 1)
            if (stage.dataset.diving !== diving) stage.dataset.diving = diving
          } } })
          .to('[data-copy]', { y: -90, opacity: 0, duration: 0.15 }, 0)
          .to('[data-fade]', { autoAlpha: 0, duration: 0.2 }, 0.14)
          .to('[data-zoom]', { x: shift('x'), y: shift('y'), duration: 0.45, ease: 'power2.inOut' }, 0.1)
          .to('[data-zoom]', { scale: to.scale / DETAIL, force3D: true, duration: 0.8, ease: 'power3.in' }, 0)
          // The last stretch is the next section settling in.
          .to({}, { duration: 0.2 })
      })
      mm.add('(max-width: 1023px) and (prefers-reduced-motion: no-preference)', () => {
        gsap.to('[data-zoom]', { scale: 1.22, ease: 'none', scrollTrigger: { trigger: '[data-box]', start: 'top 45%', end: 'bottom top', scrub: 0.5 } })
      })
    },
    { scope: root },
  )
  return (
    <section ref={root} className={cx('dive relative', over && 'dive-over')}>
      <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-10 px-5 pt-8 pb-16 sm:px-8 sm:pb-24 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8 lg:py-0 2xl:px-16">
        <div data-copy className="pointer-events-auto relative z-10">
          <h1 data-title className="font-display text-[clamp(2.75rem,13vw,5rem)] leading-[0.98] font-bold tracking-[-0.045em] text-balance lg:text-[clamp(4rem,6.4vw,8rem)]">{title}</h1>
          <div data-rest className="mt-6 max-w-xl text-lg leading-relaxed text-dim lg:mt-8 lg:text-xl">{children}</div>
        </div>
        <div data-box className={cx('pointer-events-auto mx-auto w-full', art === 'lock' ? 'max-w-[290px] sm:max-w-sm lg:max-w-[min(38vw,68svh)]' : 'max-w-[380px] sm:max-w-lg lg:max-w-[min(48vw,88svh)]')}>
          <div data-zoom><PageArt art={art} address={address} /></div>
        </div>
      </div>
    </section>
  )
}
