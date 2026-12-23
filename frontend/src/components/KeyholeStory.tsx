/**
 * The home page opening, told by scrolling: a coin drops into the Klyro keyhole, the eye blinks, the visitor goes
 * through the keyhole, and inside the payment lands as USDC, splits and reaches a bank. The same steps are plain
 * text for people who asked for less motion and on screens too short for the scene.
 */
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useGSAP } from '@gsap/react'
import { motion, useSpring } from 'motion/react'
import { Check, Fingerprint } from 'lucide-react'
import { market } from '../lib/stellar'
import { TokenLogo } from './TokenLogo'
import { cx } from './ui'

gsap.registerPlugin(useGSAP, ScrollTrigger)

const PLAIN = '(prefers-reduced-motion: reduce), (max-height: 560px), (max-width: 1023px) and (max-height: 690px)'

const STEPS = [
  { title: 'Someone pays your link.', body: 'They send BTC, USDT, ETH or another coin from the wallet they already use. They don’t need a Klyro account.' },
  { title: 'It lands as USDC.', body: 'Digital dollars, in an account you own. Your face or fingerprint is the key.' },
  { title: 'It splits the way you set.', body: 'Keep some, send some home. Your account limits how much each split can send, and you can cancel it any time.' },
  { title: 'Naira reaches your bank.', body: 'Choose the bank, check the account name, approve with one touch.' },
]

/** Coins waiting around the keyhole: where each rests, in keyhole widths from the eye. The first one drops in and
 *  lands as USDC, so it must be a coin Klyro converts: XLM paid on Stellar arrives as XLM. */
const COINS: { symbol: string; network?: string; x: number; y: number; size: number }[] = [
  { symbol: 'BTC', x: 0.5, y: -0.36, size: 0.2 },
  { symbol: 'XLM', x: -0.08, y: -0.6, size: 0.22 },
  { symbol: 'USDT', network: 'Tron', x: -0.54, y: -0.22, size: 0.19 },
  { symbol: 'ETH', x: 0.5, y: 0.3, size: 0.17 },
  { symbol: 'SUI', x: -0.54, y: 0.34, size: 0.16 },
]

const PAID = 100
const SPLIT = { keep: 50, family: 20, bank: 30 }

function usePlain() {
  const [plain, setPlain] = useState(() => matchMedia(PLAIN).matches)
  useEffect(() => {
    const m = matchMedia(PLAIN)
    const on = () => setPlain(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return plain
}

function useNairaRate() {
  const [rate, setRate] = useState<number | null>(null)
  useEffect(() => {
    market.ngn().then((r) => setRate(r.rate), () => {})
  }, [])
  return rate
}

/** The keyhole. Its pupil follows the pointer and it blinks by itself. */
function Keyhole({ className }: { className?: string }) {
  const ref = useRef<SVGSVGElement>(null)
  const px = useSpring(0, { stiffness: 140, damping: 16 })
  const py = useSpring(0, { stiffness: 140, damping: 16 })
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const dx = e.clientX - (r.left + r.width / 2)
      const dy = e.clientY - (r.top + r.height * 0.375)
      const d = Math.hypot(dx, dy) || 1
      const k = Math.min(1, d / 400)
      px.set((dx / d) * 2.4 * k)
      py.set((dy / d) * 1.2 * k)
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [px, py])
  return (
    <svg ref={ref} viewBox="0 0 32 32" className={className} aria-hidden>
      <circle cx="16" cy="12" r="10" fill="var(--k-fg)" />
      <path d="M11.6 19.5 9.7 27.6A1.9 1.9 0 0 0 11.55 30h8.9a1.9 1.9 0 0 0 1.85-2.4l-1.9-8.1Z" fill="var(--k-fg)" />
      <g data-eye>
        <g className="origin-[16px_12px] animate-blink">
          <path d="M9.4 12C13 7.6 19 7.6 22.6 12 19 16.4 13 16.4 9.4 12Z" fill="var(--k-accent)" />
          <motion.circle cx="16" cy="12" r="2.3" fill="var(--k-on-accent)" style={{ x: px, y: py }} />
        </g>
      </g>
    </svg>
  )
}

function Opening() {
  return (
    <>
      <h1 className="font-display text-[clamp(2rem,11.2vw,4rem)] leading-[1.02] font-bold tracking-[-0.045em] text-balance lg:text-[clamp(4rem,6.1vw,7.5rem)]">
        <span className="block">Get paid in any coin.</span> <span className="block">Spend it in naira.</span>
      </h1>
      <p className="mt-5 max-w-lg text-lg leading-relaxed text-dim lg:mt-8 lg:text-xl">
        Money on different blockchains is hard to use together. Klyro puts it in one app: receive it, swap it, send it to other networks, pay bills or cash out to a Nigerian bank.
      </p>
      <div className="mt-7 flex flex-wrap items-center gap-x-4 gap-y-3 sm:gap-x-6 lg:mt-10">
        <Link to="/app" className="inline-flex h-12 items-center justify-center gap-2.5 rounded-full bg-fg px-6 font-semibold sm:h-14 sm:px-8 sm:text-lg text-ink transition-transform active:scale-[0.97]">
          <Fingerprint className="size-5" strokeWidth={1.8} /> Create an account
        </Link>
        <a href="#klyro-id" className="py-2 font-medium underline sm:text-lg decoration-line-strong decoration-2 underline-offset-[6px] hover:decoration-fg">
          See a pay link
        </a>
      </div>
    </>
  )
}

export function KeyholeStory() {
  return usePlain() ? <PlainStory /> : <ScrollStory />
}

function PlainStory() {
  return (
    <header className="px-5 pb-16 sm:px-8 2xl:px-16">
      <div className="grid items-center gap-10 py-8 sm:grid-cols-[1.4fr_1fr]">
        <div>
          <Opening />
        </div>
        <Keyhole className="mx-auto w-full max-w-[220px] lg:max-w-[340px]" />
      </div>
      <ol className="mt-10 grid gap-8 border-t border-line pt-10 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((s) => (
          <li key={s.title}>
            <h2 className="font-display text-2xl font-semibold tracking-tight">{s.title}</h2>
            <p className="mt-2 leading-relaxed text-dim">{s.body}</p>
          </li>
        ))}
      </ol>
    </header>
  )
}

function ScrollStory() {
  const root = useRef<HTMLElement>(null)
  const rate = useNairaRate()
  const naira = rate ? `₦${(Math.floor((SPLIT.bank * rate) / 100) * 100).toLocaleString('en-NG')}` : 'Naira'

  useGSAP(
    () => {
      const q = gsap.utils.selector(root)
      const hole = q('[data-hole]')[0] as HTMLElement
      const stage = q('[data-stage]')[0] as HTMLElement
      const K = () => hole.offsetWidth
      const coins = q('[data-coin]')
      const captions = q('[data-caption]')
      const at = (i: number, axis: 'x' | 'y') => COINS[i]![axis] * K()

      /** How far the keyhole grows before its head covers the farthest corner. */
      const cover = () => {
        const s = stage.getBoundingClientRect()
        const x = hole.offsetLeft + K() / 2
        const y = hole.offsetTop + K() * 0.375
        const far = Math.hypot(Math.max(x, s.width - x), Math.max(y, s.height - y))
        return (far / (K() * (10 / 32))) * 1.08
      }

      gsap.set(coins, { xPercent: -50, yPercent: -50, x: (i) => at(i, 'x'), y: (i) => at(i, 'y') })
      gsap.set(captions, { autoAlpha: 0, y: 40 })
      gsap.set(q('[data-inside],[data-landed],[data-split],[data-alert]'), { autoAlpha: 0 })

      const tl = gsap.timeline({
        defaults: { ease: 'power2.inOut' },
        scrollTrigger: { trigger: root.current, start: 'top top', end: 'bottom bottom', scrub: 0.5, invalidateOnRefresh: true },
      })
      const show = (i: number, t: number) => tl.to(captions[i]!, { autoAlpha: 1, y: 0, duration: 0.45, ease: 'power3.out' }, t)
      const hide = (i: number, t: number) => tl.to(captions[i]!, { autoAlpha: 0, y: -40, duration: 0.35, ease: 'power2.in' }, t)

      // The coin drops in.
      tl.to(q('[data-opening]'), { autoAlpha: 0, y: -60, duration: 0.6 }, 0.1)
      show(0, 0.65)
      tl.to(coins.slice(1), { autoAlpha: 0, scale: 0.4, x: (i) => at(i + 1, 'x') * 1.5, y: (i) => at(i + 1, 'y') * 1.5, duration: 0.7, stagger: 0.05 }, 0.1)
      tl.to(q('[data-eye]'), { scaleY: 1.35, svgOrigin: '16 12', duration: 0.5 }, 0.5)
      tl.to(coins[0]!, { x: 0, duration: 0.9, ease: 'none' }, 0.6)
      tl.to(coins[0]!, { y: 0, duration: 0.9, ease: 'power2.in' }, 0.6)
      tl.to(coins[0]!, { scale: 0, duration: 0.4, ease: 'power2.in' }, 1.2)

      // It blinks, and we go through.
      tl.to(q('[data-eye]'), { scaleY: 0, svgOrigin: '16 12', duration: 0.18, ease: 'power2.in' }, 1.9)
      hide(0, 1.8)
      tl.to(hole, { scale: cover, duration: 1, ease: 'power3.in' }, 2.05)
      tl.set(q('[data-inside]'), { autoAlpha: 1 }, 3.05)

      // It lands as dollars.
      show(1, 3.05)
      tl.fromTo(q('[data-landed]'), { autoAlpha: 0, scale: 0.2 }, { autoAlpha: 1, scale: 1, duration: 0.6, ease: 'back.out(1.6)' }, 3.05)

      // It splits.
      hide(1, 4.2)
      show(2, 4.6)
      tl.to(q('[data-landed]'), { autoAlpha: 0, scale: 0.7, duration: 0.3 }, 4.25)
      tl.set(q('[data-split]'), { autoAlpha: 1 }, 4.45)
      tl.fromTo(q('[data-part]'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: 0.55, stagger: 0.16, ease: 'power3.out' }, 4.45)
      tl.fromTo(q('[data-part-text]'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.25, stagger: 0.16 }, 4.75)

      // The bank share goes out.
      hide(2, 6)
      show(3, 6.4)
      tl.to(q('[data-part]:not([data-bank])'), { opacity: 0.35, duration: 0.4 }, 6.05)
      tl.fromTo(q('[data-tick]'), { scale: 0 }, { scale: 1, duration: 0.35, ease: 'back.out(2)' }, 6.3)
      tl.fromTo(q('[data-alert]'), { autoAlpha: 0, y: -70 }, { autoAlpha: 1, y: 0, duration: 0.5, ease: 'back.out(1.3)' }, 6.55)
      tl.to({}, { duration: 0.75 }, 7.05)
    },
    { scope: root },
  )

  // Where the scene sits: the right side on wide screens, the lower part on phones.
  const place = 'absolute left-1/2 lg:left-[73%]'
  return (
    <header ref={root} className="relative -mt-24 h-[480svh]">
      <div data-stage className="sticky top-0 h-svh overflow-hidden bg-ink">
        <div
          data-hole
          className={cx(place, 'pointer-events-none top-[calc(100svh-15rem)] -ml-[5.25rem] w-[10.5rem] origin-[50%_37.5%] sm:max-lg:top-[52svh] sm:max-lg:-ml-[17svh] sm:max-lg:w-[34svh] lg:top-1/2 lg:-mt-[min(11vw,26svh)] lg:-ml-[min(14vw,33svh)] lg:w-[min(28vw,66svh)]')}
        >
          <Keyhole className="block w-full" />
          {COINS.map((c) => (
            <span key={c.symbol} data-coin aria-hidden className="absolute top-[37.5%] left-1/2 grid rounded-full bg-white p-[3.2%] shadow-[var(--k-shadow-3)]" style={{ width: `${c.size * 100}%` }}>
              <TokenLogo symbol={c.symbol} network={c.network} className="aspect-square w-full" />
            </span>
          ))}
        </div>

        <div data-opening className="absolute inset-x-5 top-24 sm:inset-x-8 lg:inset-x-auto lg:top-1/2 lg:left-8 lg:w-[52%] lg:-translate-y-1/2 2xl:left-16">
          <Opening />
        </div>

        {/* Through the keyhole: the page's own colours, turned inside out. */}
        <div data-inside aria-hidden className="pointer-events-none absolute inset-0 bg-fg" />

        <ol>
          {STEPS.map((s, i) => (
            <li
              key={s.title}
              className={cx('pointer-events-none absolute inset-x-5 top-24 sm:inset-x-8 lg:inset-x-auto lg:top-1/2 lg:left-8 lg:w-[44%] lg:-translate-y-1/2 2xl:left-16', i > 0 && 'text-ink')}
            >
              <div data-caption>
                <h2 className="font-display text-[clamp(2.25rem,9.5vw,3.5rem)] leading-[1.04] font-bold tracking-[-0.04em] text-balance lg:text-[clamp(3.25rem,5vw,6rem)]">{s.title}</h2>
                <p className={cx('mt-4 max-w-md text-lg leading-relaxed lg:mt-6 lg:text-xl', i > 0 ? 'opacity-75' : 'text-dim')}>{s.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <div aria-hidden className={cx(place, 'pointer-events-none top-[66svh] w-[min(88vw,27rem)] -translate-x-1/2 -translate-y-1/2 lg:top-1/2 lg:w-[min(38vw,34rem)]')}>
          <div data-landed className="absolute inset-0 grid place-content-center justify-items-center text-ink">
            <TokenLogo symbol="USDC" className="size-28 lg:size-40" />
            <p className="mt-5 font-display text-5xl font-bold tracking-[-0.04em] tabular-nums lg:text-7xl">{PAID}.00</p>
            <p className="mt-1 text-lg opacity-75">USDC on Stellar</p>
          </div>

          <div data-split>
            <div data-alert className="mb-3 flex items-center gap-3 rounded-card bg-mint p-4 text-panel lg:p-5">
              <span data-tick className="grid size-10 shrink-0 place-items-center rounded-full bg-panel text-mint">
                <Check className="size-5" strokeWidth={3} />
              </span>
              <span>
                <span className="block font-display text-xl font-semibold tracking-tight tabular-nums lg:text-2xl">{naira} in your bank</span>
                <span className="block text-sm">Sent from Klyro, just now</span>
              </span>
            </div>
            <Part name="Yours to keep" amount={SPLIT.keep} className="h-32 bg-acid text-on-acid lg:h-44" />
            <Part name="Mum" amount={SPLIT.family} className="mt-1.5 h-16 bg-dim text-panel lg:h-20" />
            <Part name="To your bank" amount={SPLIT.bank} bank className="mt-1.5 h-20 bg-ink text-fg lg:h-28" />
            <p className="mt-3 text-sm text-ink/70">Example amounts. You see the rate and every fee before you approve.</p>
          </div>
        </div>
      </div>
    </header>
  )
}

function Part({ name, amount, bank, className }: { name: string; amount: number; bank?: boolean; className: string }) {
  return (
    <div data-part data-bank={bank || undefined} className={cx('rounded-tile px-5', className)}>
      <p data-part-text className="flex h-full items-center justify-between gap-3">
        <span className="text-lg font-medium">{name}</span>
        <span className="flex items-center gap-2.5 font-display text-2xl font-semibold tracking-tight tabular-nums lg:text-3xl">
          <TokenLogo symbol="USDC" className="size-6 lg:size-7" />
          {amount}
        </span>
      </p>
    </div>
  )
}
