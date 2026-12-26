/** The full-screen "it worked" moment: a check that draws itself, the amount, who or where it went. */
import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { ReceiptText } from 'lucide-react'
import { Avatar, haptic } from './Pro'
import { Button } from './ui'
import { NetworkLogo } from './TokenLogo'
import { successSound } from '../lib/successSound'

gsap.registerPlugin(useGSAP)

export interface SuccessChip {
  /** "To" or "From". */
  label: string
  name: string
  /** A second line, e.g. "OPay ••2521". */
  sub?: string
  /** A wallet address: shows its face. */
  seed?: string
  /** Shown instead of a face (a bank, naira). */
  icon?: ReactNode
}

/** `failed`: the payment went through but what it paid for did not (a refunded cash-out): a cross, not a check. */
export function SuccessScreen({ verb, big, sub, chip, footer, receiptHash, check, failed, onDone }: { verb: string; big: ReactNode; sub?: string; chip?: SuccessChip; footer?: string; receiptHash?: string; /** Where to check it, when it was sent on another network. */ check?: { network: string; url: string }; failed?: boolean; onDone: () => void }) {
  useEffect(() => {
    haptic(failed ? 'warn' : 'success')
    if (!failed) successSound()
  }, [failed])
  const tone = failed ? 'var(--color-bad)' : 'var(--color-mint, #34d399)'
  useEffect(() => {
    const k = (e: KeyboardEvent) => (e.key === 'Escape' || e.key === 'Enter') && onDone()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onDone])
  const root = useRef<HTMLDivElement>(null)
  // One timeline: the ring draws, the mark lands with a burst of sparks, then the words settle in order.
  useGSAP(
    () => {
      const q = gsap.utils.selector(root)
      const mm = gsap.matchMedia()
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        const ring = q('[data-ring]')[0] as unknown as SVGGeometryElement
        const tick = q('[data-tick]')[0] as unknown as SVGGeometryElement
        const rl = ring.getTotalLength()
        const tl2 = tick.getTotalLength()
        gsap.set(ring, { strokeDasharray: rl, strokeDashoffset: rl })
        gsap.set(tick, { strokeDasharray: tl2, strokeDashoffset: tl2 })
        gsap.set(q('[data-line]'), { autoAlpha: 0, y: 14 })
        const tl = gsap.timeline({ defaults: { ease: 'power3.out' } })
        tl.fromTo(q('[data-glow]'), { scale: 0.4, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 1.1 }, 0)
          .fromTo(q('[data-mark]'), { scale: 0.7 }, { scale: 1, duration: 0.7, ease: 'back.out(2.2)', transformOrigin: '50% 50%' }, 0)
          .to(ring, { strokeDashoffset: 0, duration: 0.6, ease: 'power2.inOut' }, 0)
          .to(tick, { strokeDashoffset: 0, duration: 0.4, ease: 'power2.out' }, '>-0.1')
        if (failed) {
          tl.to(q('[data-mark]'), { x: 7, duration: 0.07, repeat: 5, yoyo: true, ease: 'sine.inOut' }, '>')
        } else {
          tl.to(q('[data-mark]'), { scale: 1.14, duration: 0.18, yoyo: true, repeat: 1, ease: 'power2.out' }, '<0.25')
          q('[data-spark]').forEach((el, i) => {
            const a = (i / 14) * Math.PI * 2
            const d = 70 + (i % 3) * 14
            tl.fromTo(el, { x: 0, y: 0, scale: 1, autoAlpha: 1 }, { x: Math.cos(a) * d, y: Math.sin(a) * d, scale: 0, autoAlpha: 0, duration: 0.8, ease: 'power2.out' }, '<0.02')
          })
        }
        tl.to(q('[data-line]'), { autoAlpha: 1, y: 0, duration: 0.6, stagger: 0.1 }, '-=0.55')
      })
      mm.add('(prefers-reduced-motion: reduce)', () => {
        gsap.set(q('[data-ring]'), { strokeDasharray: 'none' })
      })
    },
    { scope: root, dependencies: [failed] },
  )
  return (
    <motion.div role="dialog" aria-modal="true" aria-label={verb} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="theme-dark fixed inset-0 z-[70] flex flex-col items-center justify-center bg-panel px-6 text-center text-fg">
      <div ref={root} className="contents">
      <div aria-hidden data-glow className={`pointer-events-none absolute top-1/4 left-1/2 size-96 -translate-x-1/2 rounded-full blur-3xl ${failed ? 'bg-bad/15' : 'bg-mint/15'}`} />
      <div className="relative size-24">
        <svg viewBox="0 0 96 96" className="relative size-24 overflow-visible" data-mark>
          <circle data-ring cx="48" cy="48" r="44" fill="none" stroke={tone} strokeWidth="5" strokeLinecap="round" transform="rotate(-90 48 48)" />
          <path data-tick d={failed ? 'M34 34l28 28M62 34L34 62' : 'M30 50l12 12 25-27'} fill="none" stroke={tone} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {/* A ring of sparks flies out as it lands. */}
        {Array.from({ length: 14 }, (_, i) => (
          <span key={i} aria-hidden data-spark={i} className="pointer-events-none absolute top-1/2 left-1/2 size-1.5 rounded-full" style={{ background: tone, opacity: 0 }} />
        ))}
      </div>
      <p data-line className="mt-6 text-sm text-dim">
        {verb}
      </p>
      <p data-line data-big className="font-display text-5xl font-semibold tracking-tight tabular-nums">
        {big}
      </p>
      {sub && <p data-line className="mt-1 text-sm text-dim tabular-nums">{sub}</p>}
      {chip && (
        <div data-line className="mt-8 flex max-w-full items-center gap-3 rounded-full bg-raise py-2 pr-5 pl-2">
          {chip.icon ? <span className="grid size-9 shrink-0 place-items-center rounded-full bg-line text-fg">{chip.icon}</span> : <Avatar seed={chip.seed ?? chip.name} name={chip.name} size={36} />}
          <span className="min-w-0 text-left text-sm">
            <span className="block text-xs text-dim">{chip.label}</span>
            <span className="block truncate font-medium">{chip.name}</span>
            {chip.sub && <span className="block truncate text-xs text-dim">{chip.sub}</span>}
          </span>
        </div>
      )}
      <div data-line className="mt-10 flex w-full max-w-xs flex-col gap-2">
        <Button variant="primary" className="h-12 text-base" onClick={onDone} autoFocus>
          Done
        </Button>
        {receiptHash && (
          <Link to={`/receipt/${receiptHash}`} onClick={onDone} className="flex h-12 items-center justify-center gap-2 rounded-full bg-raise text-sm font-medium hover:bg-line">
            <ReceiptText className="size-4" /> Share receipt
          </Link>
        )}
        {check && (
          <a href={check.url} target="_blank" rel="noreferrer" className="flex h-12 items-center justify-center gap-2 rounded-full bg-raise text-sm font-medium hover:bg-line">
            <NetworkLogo network={check.network} className="size-4" /> View on {check.network}
          </a>
        )}
      </div>
      </div>
      {footer && <p className="absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] px-6 text-xs text-faint">{footer}</p>}
    </motion.div>
  )
}
