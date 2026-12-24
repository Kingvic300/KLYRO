/**
 * The big drawing at the top of each public page. Each puts the home page's eye in the object its page is about: two
 * links, a padlock, a magnifying glass, a pair of braces. Each acts once on arrival and again when pointed at. The eye follows the
 * pointer. Still, they show the finished picture.
 */
import { useRef, type ReactNode } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { cx } from './ui'

gsap.registerPlugin(useGSAP)

export type Art = 'link' | 'lock' | 'lens' | 'code'

/** The Klyro eye, centred on (x, y). `s` is how much bigger than the logo's. */
function Eye({ x, y, s }: { x: number; y: number; s: number }) {
  return (
    <g transform={`translate(${x - 16 * s} ${y - 12 * s}) scale(${s})`}>
      <g data-eye>
        <g className="origin-[16px_12px] animate-blink">
          <path d="M9.4 12C13 7.6 19 7.6 22.6 12 19 16.4 13 16.4 9.4 12Z" fill="var(--k-accent)" />
          <circle data-pupil cx="16" cy="12" r="2.3" fill="var(--k-on-accent)" />
        </g>
      </g>
    </g>
  )
}

const ROWS = (address: string) => address.match(/.{1,14}/g) ?? []

function drawing(art: Art, address: string): ReactNode {
  if (art === 'link')
    return (
      <g transform="rotate(-10 180 130)" fill="none" strokeWidth="30">
        <clipPath id="art-over"><rect x="150" y="20" width="90" height="100" /></clipPath>
        <g data-left><rect x="20" y="60" width="190" height="140" rx="70" stroke="var(--k-fg)" /></g>
        <g data-right><rect x="150" y="60" width="190" height="140" rx="70" stroke="var(--k-accent)" /></g>
        {/* The first link again, over the second at one crossing only: that is what makes them interlock. */}
        <g data-left><rect x="20" y="60" width="190" height="140" rx="70" stroke="var(--k-fg)" clipPath="url(#art-over)" /></g>
        <g data-left><Eye x={86} y={130} s={6.2} /></g>
        <g data-fade><g data-coin transform="translate(276 130)">
          <image data-usdc href="/tokens/usdc.webp" x="-36" y="-36" width="72" height="72" />
          <image data-btc href="/tokens/btc.webp" x="-36" y="-36" width="72" height="72" opacity="0" />
        </g></g>
      </g>
    )
  if (art === 'lock')
    return (
      <>
        <path data-shackle d="M115 170v-55a65 65 0 0 1 130 0v55" fill="none" stroke="var(--k-fg)" strokeWidth="32" strokeLinecap="round" />
        <g data-body>
          <rect x="60" y="145" width="240" height="180" rx="48" fill="var(--k-fg)" />
          <Eye x={180} y={235} s={11} />
        </g>
      </>
    )
  if (art === 'lens') {
    const text = (mark: object) => ROWS(address).map((r, i) => [...r].map((ch, j) => <text key={`${i}-${j}`} {...mark} x={8 + j * 26} y={60 + i * 74}>{ch}</text>))
    return (
      <>
        <clipPath id="art-glass"><circle cx="226" cy="162" r="77" /></clipPath>
        <g data-fade className="font-mono" fontSize="27" fontWeight="600" fill="var(--k-fg)">{text({ 'data-ch': '' })}</g>
        <g data-lens>
          <path d="M296 232l54 54" stroke="var(--k-fg)" strokeWidth="34" strokeLinecap="round" />
          <circle data-fade cx="226" cy="162" r="88" fill="var(--k-ink)" />
          {/* What the glass is over, twice as big. */}
          <g data-fade clipPath="url(#art-glass)">
            <g data-big opacity="0" className="font-mono" fontSize="27" fontWeight="600" fill="var(--k-accent)">{text({})}</g>
          </g>
          <circle cx="226" cy="162" r="88" fill="none" stroke="var(--k-fg)" strokeWidth="24" />
          <g data-fade><Eye x={226} y={162} s={9.5} /></g>
        </g>
      </>
    )
  }
  return (
    <>
      <g fill="none" stroke="var(--k-fg)" strokeWidth="28" strokeLinecap="round" strokeLinejoin="round">
        <path data-left d="M104 30C58 30 76 74 70 104c-3 16-16 26-38 26 22 0 35 10 38 26 6 30-12 74 34 74" />
        <path data-right d="M256 30c46 0 28 44 34 74 3 16 16 26 38 26-22 0-35 10-38 26-6 30 12 74-34 74" />
      </g>
      <Eye x={180} y={130} s={10} />
    </>
  )
}

const BOX: Record<Art, string> = { link: '0 0 360 260', lock: '0 0 360 340', lens: '0 0 380 320', code: '0 0 360 260' }

function act(art: Art, q: gsap.utils.SelectorFunc) {
  const tl = gsap.timeline({ defaults: { ease: 'power3.out' } })
  const open = (at: number | string) => tl.fromTo(q('[data-eye]'), { scaleY: 0.05, svgOrigin: '16 12' }, { scaleY: 1, duration: 0.5, ease: 'back.out(2)' }, at)
  if (art === 'link') {
    tl.fromTo(q('[data-left]'), { x: -34 }, { x: 0, duration: 0.7, ease: 'back.out(1.8)' }, 0).fromTo(q('[data-right]'), { x: 34 }, { x: 0, duration: 0.7, ease: 'back.out(1.8)' }, 0)
    open(0.35)
    // Bitcoin drops into their link, turns over, and is USDC.
    return tl
      .set(q('[data-btc]'), { opacity: 1 }, 0)
      .set(q('[data-usdc]'), { opacity: 0 }, 0)
      .fromTo(q('[data-coin]'), { x: 330, y: -10, rotation: 200, scaleX: 1, opacity: 0 }, { x: 276, y: 130, rotation: 0, opacity: 1, duration: 0.8, ease: 'bounce.out' }, 0.55)
      .to(q('[data-coin]'), { scaleX: 0, duration: 0.2, ease: 'power2.in' }, 1.65)
      .set(q('[data-btc]'), { opacity: 0 })
      .set(q('[data-usdc]'), { opacity: 1 })
      .to(q('[data-coin]'), { scaleX: 1, duration: 0.45, ease: 'back.out(2.5)' })
  }
  if (art === 'lock') {
    tl.fromTo(q('[data-shackle]'), { y: -46 }, { y: -46, duration: 0.35 })
      .to(q('[data-shackle]'), { y: 0, duration: 0.2, ease: 'power3.in' })
      .fromTo(q('[data-body]'), { y: 0 }, { y: 9, duration: 0.08, yoyo: true, repeat: 1, ease: 'power1.out' })
    return open('-=0.05')
  }
  if (art === 'lens') {
    // The glass reads the address line by line, showing it twice as big. What it has passed over turns dark.
    const chars = q('[data-ch]')
    const big = q('[data-big]')
    const lens = q('[data-lens]')
    const at = (x: number, y: number) => [{ x, y }, { x: -226 - 2 * x, y: -162 - 2 * y, scale: 2, svgOrigin: '0 0' }] as const
    const [l0, b0] = at(-200, -112)
    tl.set(chars, { opacity: 0.2 }, 0).set(lens, l0, 0).set(big, { ...b0, opacity: 1 }, 0).set(q('[data-eye]'), { scaleY: 0, svgOrigin: '16 12' }, 0)
    const path: [number, number, number][] = [[72, -112, 0.8], [-200, -38, 0.45], [72, 36, 0.8], [0, 0, 0.6]]
    let t = 0.25
    for (const [x, y, duration] of path) {
      const [l, b] = at(x, y)
      tl.to(lens, { ...l, duration, ease: 'sine.inOut' }, t).to(big, { ...b, duration, ease: 'sine.inOut' }, t)
      t += duration
    }
    tl.to(chars, { opacity: 1, duration: 0.2, stagger: 2 / Math.max(1, chars.length) }, 0.3).to(big, { opacity: 0, duration: 0.2 }, t - 0.2)
    open(t - 0.1)
    return tl
  }
  tl.fromTo(q('[data-left]'), { x: 74 }, { x: 0, duration: 0.8, ease: 'back.out(1.7)' }, 0.1).fromTo(q('[data-right]'), { x: -74 }, { x: 0, duration: 0.8, ease: 'back.out(1.7)' }, 0.1)
  return open(0.35)
}

export function PageArt({ art, address = '', className }: { art: Art; address?: string; className?: string }) {
  const ref = useRef<SVGSVGElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const svg = ref.current!
        const q = gsap.utils.selector(svg)
        const tl = act(art, q)
        const pupil = q('[data-pupil]')[0]!
        const px = gsap.quickTo(pupil, 'x', { duration: 0.5, ease: 'power3.out' })
        const py = gsap.quickTo(pupil, 'y', { duration: 0.5, ease: 'power3.out' })
        const look = (e: PointerEvent) => {
          // Diving into the eye: it looks straight ahead.
          if (svg.closest('[data-diving="true"]')) return void (px(0), py(0))
          const r = q('[data-eye]')[0]!.getBoundingClientRect()
          const dx = e.clientX - (r.left + r.width / 2)
          const dy = e.clientY - (r.top + r.height / 2)
          const d = Math.hypot(dx, dy) || 1
          const k = Math.min(1, d / 400)
          px((dx / d) * 2.4 * k)
          py((dy / d) * 1.2 * k)
        }
        const again = () => void (tl.isActive() || tl.restart())
        addEventListener('pointermove', look)
        svg.addEventListener('pointerenter', again)
        return () => {
          removeEventListener('pointermove', look)
          svg.removeEventListener('pointerenter', again)
        }
      })
    },
    { scope: ref },
  )
  return <svg ref={ref} viewBox={BOX[art]} className={cx('block h-auto w-full overflow-visible', className)} aria-hidden>{drawing(art, address)}</svg>
}
