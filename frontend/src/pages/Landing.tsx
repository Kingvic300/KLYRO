/** The public home page, with the site header and footer other public pages use. */
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useMotionValueEvent, useReducedMotion, useScroll, useSpring, useTransform } from 'motion/react'
import { ArrowRight, ArrowUpRight, Check, Fingerprint, X } from 'lucide-react'
import { Logo, Mark } from '../components/Logo'
import { ThemeToggle, cx, ease } from '../components/ui'
import { useSlot } from '../lib/hooks'
import { fmtUsd, getSolPrice } from '../lib/solana'
import { Snippet } from './Developers'
import { NetworkLogo, TokenLogo } from '../components/TokenLogo'

const wrap = 'w-full px-5 sm:px-8 2xl:px-16'

/* ------------------------------------------------------------------ nav */

const links = [
  { label: 'Features', href: '/#features' },
  { label: 'How it works', href: '/#how' },
  { label: 'Roadmap', href: '/#roadmap' },
  { label: 'Developers', href: '/developers' },
]

export function SiteNav() {
  const [open, setOpen] = useState(false)
  const [hover, setHover] = useState<string | null>(null)
  const [compact, setCompact] = useState(false)
  const { scrollY, scrollYProgress } = useScroll()
  const progress = useSpring(scrollYProgress, { stiffness: 200, damping: 30 })
  const { pathname } = useLocation()
  useMotionValueEvent(scrollY, 'change', (y) => setCompact(y > 40))
  useEffect(() => setOpen(false), [pathname])

  return (
    <>
      <div className="h-24" aria-hidden />
      <header className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-3 pt-4">
        <motion.nav
          layout
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 260, damping: 30 }}
          className={cx(
            'pointer-events-auto relative w-full overflow-hidden border border-line bg-panel/85 shadow-[0_12px_40px_-16px_rgb(16_16_28/0.25)] backdrop-blur-xl',
            open ? 'max-w-md rounded-[28px]' : 'max-w-fit rounded-full',
          )}
        >
          <motion.div layout="position" className={cx('flex items-center gap-1 transition-[padding] duration-300', compact ? 'p-1' : 'p-1.5')}>
            <Link to="/" aria-label="Klyro home" className="group flex items-center gap-2 rounded-full py-1 pr-3 pl-2.5">
              <Mark className={cx('transition duration-300 group-hover:-rotate-12', compact ? 'size-7' : 'size-8')} />
              <span className="font-display text-[19px] font-bold tracking-[-0.04em]">klyro</span>
            </Link>

            <span className="mx-1 hidden h-6 w-px bg-line md:block" />

            <ul className="hidden items-center md:flex" onMouseLeave={() => setHover(null)}>
              {links.map((l) => {
                const here = l.href === pathname
                const lit = hover ? hover === l.label : here
                return (
                  <li key={l.label}>
                    <a href={l.href} onMouseEnter={() => setHover(l.label)} className={cx('relative block px-3.5 py-2 text-[14.5px] font-medium transition-colors', lit ? 'text-fg' : 'text-dim')}>
                      {lit && <motion.span layoutId="dock-marker" className="absolute inset-x-3 bottom-1.5 h-[5px] rounded-full bg-acid" transition={{ type: 'spring', stiffness: 520, damping: 36 }} />}
                      <span className="relative">{l.label}</span>
                    </a>
                  </li>
                )
              })}
            </ul>

            <span className="ml-auto flex items-center gap-1 pl-2">
              <ThemeToggle className="border-transparent" />
              <Link
                to="/app"
                className={cx(
                  'group hidden items-center gap-2 rounded-full bg-fg pr-4 pl-1 text-sm font-semibold text-ink transition-[height,transform] duration-300 active:scale-[0.97] sm:inline-flex',
                  compact ? 'h-9' : 'h-10',
                )}
              >
                <span className={cx('grid place-items-center rounded-full bg-acid text-on-acid transition duration-300', compact ? 'size-7' : 'size-8')}>
                  <Fingerprint className="size-4 transition-transform duration-500 group-hover:rotate-[360deg]" strokeWidth={2} />
                </span>
                Open wallet
              </Link>
              <button
                className="grid size-10 place-items-center rounded-full text-fg hover:bg-raise md:hidden"
                onClick={() => setOpen(!open)}
                aria-label={open ? 'Close menu' : 'Open menu'}
                aria-expanded={open}
              >
                <span className="relative block h-3 w-[18px]">
                  <span className={cx('absolute left-0 h-0.5 w-[18px] rounded bg-current transition duration-300', open ? 'top-[5px] rotate-45' : 'top-0')} />
                  <span className={cx('absolute left-0 h-0.5 w-[18px] rounded bg-current transition duration-300', open ? 'top-[5px] -rotate-45' : 'top-2.5')} />
                </span>
              </button>
            </span>
          </motion.div>

          <AnimatePresence initial={false}>
            {open && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.3, ease }} className="md:hidden">
                <ul className="px-3 pt-1 pb-2">
                  {links.map((l, i) => (
                    <motion.li key={l.label} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 + i * 0.05 }}>
                      <a href={l.href} onClick={() => setOpen(false)} className="flex items-center justify-between rounded-2xl px-3 py-3 font-display text-2xl font-semibold tracking-tight hover:bg-raise">
                        {l.label}
                        <ArrowRight className="size-5 text-faint" />
                      </a>
                    </motion.li>
                  ))}
                </ul>
                <div className="p-3 pt-0">
                  <Link to="/app" className="flex h-12 items-center justify-center gap-2 rounded-full bg-acid font-semibold text-on-acid">
                    <Fingerprint className="size-5" strokeWidth={1.8} /> Open wallet
                  </Link>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <motion.span aria-hidden style={{ scaleX: progress }} className="absolute inset-x-6 bottom-0 h-[2px] origin-left rounded-full bg-acid" />
        </motion.nav>
      </header>
    </>
  )
}

/* ------------------------------------------------------------------ the eye */

/** The Klyro keyhole, large. Its pupil follows the pointer and it blinks. */
function WatchingKeyhole({ className }: { className?: string }) {
  const ref = useRef<SVGSVGElement>(null)
  const px = useSpring(0, { stiffness: 140, damping: 16 })
  const py = useSpring(0, { stiffness: 140, damping: 16 })
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const cx = r.left + r.width / 2
      const cy = r.top + r.height * 0.375
      const dx = e.clientX - cx
      const dy = e.clientY - cy
      const d = Math.hypot(dx, dy) || 1
      const k = Math.min(1, d / 400)
      px.set((dx / d) * 2.4 * k)
      py.set((dy / d) * 1.2 * k)
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [px, py])
  return (
    <svg ref={ref} viewBox='0 0 32 32' className={className} aria-hidden>
      <circle cx='16' cy='12' r='10' fill='var(--k-fg)' />
      <path d='M11.6 19.5 9.7 27.6A1.9 1.9 0 0 0 11.55 30h8.9a1.9 1.9 0 0 0 1.85-2.4l-1.9-8.1Z' fill='var(--k-fg)' />
      <g className='origin-[16px_12px] animate-blink'>
        <path d='M9.4 12C13 7.6 19 7.6 22.6 12 19 16.4 13 16.4 9.4 12Z' fill='var(--k-accent)' />
        <motion.circle cx='16' cy='12' r='2.3' fill='var(--k-on-accent)' style={{ x: px, y: py }} />
      </g>
    </svg>
  )
}

/* ------------------------------------------------------------------ hold to approve */

const CHECKS = ['Challenge matches this transfer', 'Origin is klyro', 'Relying party matches', 'You were present and verified', 'P-256 signature is valid']

function HoldToApprove() {
  const [progress, setProgress] = useState(0)
  const [done, setDone] = useState(false)
  const raf = useRef(0)
  const start = useRef(0)
  const HOLD = 1400

  function begin() {
    if (done) return
    start.current = performance.now() - progress * HOLD
    const tick = (t: number) => {
      const p = Math.min(1, (t - start.current) / HOLD)
      setProgress(p)
      if (p < 1) raf.current = requestAnimationFrame(tick)
      else setDone(true)
    }
    raf.current = requestAnimationFrame(tick)
  }
  function end() {
    cancelAnimationFrame(raf.current)
    if (!done) {
      const from = progress
      const t0 = performance.now()
      const back = (t: number) => {
        const p = Math.max(0, from - (t - t0) / 400)
        setProgress(p)
        if (p > 0) raf.current = requestAnimationFrame(back)
      }
      raf.current = requestAnimationFrame(back)
    }
  }
  useEffect(() => () => cancelAnimationFrame(raf.current), [])
  const passed = done ? CHECKS.length : Math.floor(progress * CHECKS.length)
  const C = 2 * Math.PI * 46
  const still = useReducedMotion()
  const holding = progress > 0 && !done
  const idle = !holding && !done && !still

  return (
    <div className='grid items-center gap-10 md:grid-cols-[auto_1fr] md:gap-12'>
      <div className='flex flex-col items-center'>
        <button
          onPointerDown={begin}
          onPointerUp={end}
          onPointerLeave={end}
          onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && begin()}
          onKeyUp={end}
          aria-label={done ? 'Approved' : 'Press and hold to approve'}
          className='relative grid size-48 touch-none select-none place-items-center rounded-full sm:size-56'
        >
          {/* Idle: rings ripple out to invite a press. */}
          {idle &&
            [0, 1].map((i) => (
              <motion.span
                key={i}
                aria-hidden
                className='pointer-events-none absolute inset-0 rounded-full border-2 border-acid'
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: [0.9, 1.25], opacity: [0.45, 0] }}
                transition={{ duration: 2.4, repeat: Infinity, delay: i * 1.2, ease: 'easeOut' }}
              />
            ))}
          {/* Approved: one burst outward. */}
          <AnimatePresence>
            {done && !still && (
              <motion.span
                key='burst'
                aria-hidden
                className='pointer-events-none absolute inset-0 rounded-full border-4 border-mint'
                initial={{ scale: 1, opacity: 0.7 }}
                animate={{ scale: 1.45, opacity: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.8, ease: 'easeOut' }}
              />
            )}
          </AnimatePresence>
          <svg viewBox='0 0 100 100' className='absolute inset-0 -rotate-90'>
            <circle cx='50' cy='50' r='46' fill='none' stroke='var(--k-line)' strokeWidth='4' />
            <circle cx='50' cy='50' r='46' fill='none' stroke={done ? 'var(--k-mint)' : 'var(--k-accent)'} strokeWidth='4' strokeLinecap='round' strokeDasharray={C} strokeDashoffset={C * (1 - progress)} />
          </svg>
          <motion.span
            animate={{ scale: holding ? 0.94 - progress * 0.03 : 1 }}
            whileHover={still || done ? undefined : { scale: 1.03 }}
            transition={{ type: 'spring', stiffness: 400, damping: 24 }}
            style={{ boxShadow: holding && !still ? `0 0 ${12 + progress * 36}px color-mix(in oklab, var(--k-accent) ${30 + progress * 40}%, transparent)` : undefined }}
            className={cx('relative grid size-40 place-items-center overflow-hidden rounded-full transition-colors duration-500 sm:size-44', done ? 'bg-mint text-white' : 'bg-acid text-on-acid')}
          >
            {/* Holding: a scan line sweeps the fingerprint. */}
            {holding && !still && (
              <motion.span
                aria-hidden
                className='pointer-events-none absolute inset-x-6 h-0.5 rounded-full bg-current opacity-60 shadow-[0_0_12px_currentColor]'
                initial={{ top: '22%' }}
                animate={{ top: ['22%', '78%', '22%'] }}
                transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
              />
            )}
            <AnimatePresence mode='wait'>
              {done ? (
                <motion.span key='ok' initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 14 }}>
                  <Check className='size-20' strokeWidth={2.5} />
                </motion.span>
              ) : (
                <motion.span
                  key='fp'
                  initial={{ scale: 0.6, opacity: 0 }}
                  animate={idle ? { scale: [1, 1.06, 1], opacity: [0.85, 1, 0.85] } : { scale: 1, opacity: 1 }}
                  transition={idle ? { duration: 2.4, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.2 }}
                  exit={{ scale: 0.6, opacity: 0 }}
                >
                  <Fingerprint className='size-20' strokeWidth={1.4} />
                </motion.span>
              )}
            </AnimatePresence>
          </motion.span>
        </button>
        <div className='mt-5 h-5 text-center text-sm text-dim' aria-live='polite'>
          <AnimatePresence mode='wait' initial={false}>
            <motion.p
              key={done ? 'done' : holding ? 'hold' : 'idle'}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
            >
              {done ? 'Approved. Nothing was sent; this is a demo.' : holding ? `Keep holding… ${Math.round(progress * 100)}%` : 'Press and hold'}
            </motion.p>
          </AnimatePresence>
        </div>
        {done && (
          <button onClick={() => (setDone(false), setProgress(0))} className='mt-2 text-sm font-medium underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg'>
            Try again
          </button>
        )}
      </div>
      <div>
        <p className='font-display text-2xl font-semibold tracking-tight'>Send 25 USDC to Tola</p>
        <p className='mt-1 text-dim'>Fee sponsored. Your fingerprint or face signs; your on-chain account checks:</p>
        <ul className='mt-6 space-y-3'>
          {CHECKS.map((c, i) => {
            const ok = i < passed
            return (
              <li key={c} className='flex items-center gap-3'>
                <motion.span
                  animate={{ scale: ok ? [0.6, 1.15, 1] : 1 }}
                  transition={{ duration: 0.35 }}
                  className={cx('grid size-7 shrink-0 place-items-center rounded-full transition-colors', ok ? 'bg-mint text-white' : 'border-2 border-dashed border-line-strong')}
                >
                  {ok && <Check className='size-4' strokeWidth={3} />}
                </motion.span>
                <span className={cx('text-lg transition-colors', ok ? 'text-fg' : 'text-faint')}>{c}</span>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ content */

const features = [
  { name: 'Fingerprint or face', body: 'Face ID, a fingerprint, your device PIN or a security key. No browser support? A PIN-locked key works anywhere, no Bluetooth needed.' },
  { name: 'Smart account', body: 'An on-chain account with its own rules: spending limits per transfer and per day, extra signers and an emergency lock, on Stellar, Solana and Starknet.' },
  { name: 'Guardians', body: 'People or devices you trust can move your wallet to a new key after a timelock. You get an email the moment they start.' },
  { name: 'No gas token', body: 'The network fee is a few cents taken from the payment, so you never need a gas token to get started.' },
  { name: 'Session keys', body: 'Let a game or a trading app act within a USDC limit for a few hours, then revoke it in one tap.' },
  { name: 'Naira', body: 'Buy USDC by bank transfer, cash out to any Nigerian bank, pay for airtime and electricity.' },
]

const compare: [string, string, string][] = [
  ['Getting started', 'Write down 24 words and store them safely', 'Confirm with your face or fingerprint'],
  ['Losing your phone', 'Without the words, the money is gone', 'Guardians move your wallet to a new key'],
  ['First transaction', 'Buy a gas token first', 'A tiny USDC fee'],
  ['Approving', 'Sign data you can’t read', 'A plain summary with risks, checked on-chain'],
  ['Spending', 'One key can empty the wallet', 'Daily and per-transfer limits in USDC'],
]

const phases: { p: string; t: string; done?: boolean; now?: boolean }[] = [
  { p: 'Phase 1', t: 'Smart wallet foundation', done: true },
  { p: 'Phase 2', t: 'Guardians, timelocks, session keys', done: true },
  { p: 'Phase 3', t: 'SDK, API and app keys', done: true },
  { p: 'Phase 4', t: 'Wallet policies: limits, allowlist, lock', done: true },
  { p: 'Phase 5', t: 'One USDC balance across every chain', now: true },
]

function useSolPrice() {
  const [p, setP] = useState<number | null>(null)
  useEffect(() => {
    getSolPrice().then(setP).catch(() => {})
  }, [])
  return p
}

const rise = { initial: { opacity: 0, y: 24 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, margin: '-80px' }, transition: { duration: 0.7, ease } }

/* ------------------------------------------------------------------ page */

export default function Landing() {
  const slot = useSlot()
  const price = useSolPrice()
  const [hover, setHover] = useState<number | null>(null)
  const { scrollYProgress } = useScroll()
  const eyeY = useTransform(scrollYProgress, [0, 0.3], [0, 120])

  return (
    <div className='relative overflow-x-clip'>
      <SiteNav />

      {/* Hero */}
      <header className={cx(wrap, 'relative grid items-center gap-10 pt-6 pb-14 sm:pt-12 lg:grid-cols-[1.3fr_1fr] lg:pt-20 lg:pb-24')}>
        <div className='relative z-10'>
          <motion.h1
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
            className='font-display text-[3.4rem] leading-[1.02] font-bold tracking-[-0.05em] sm:text-8xl xl:text-[8.5rem]'
          >
            It already
            <br />
            knows it’s you.
          </motion.h1>
          <motion.p initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease, delay: 0.2 }} className='mt-8 max-w-xl text-lg leading-relaxed text-dim sm:text-xl'>
            Klyro is a multi-chain wallet you open with your face or fingerprint: one fingerprint or face for Stellar, Solana, Sui, Base and Starknet. No seed phrase, no gas tokens needed for fees, and friends who can get you back in if you lose your phone.
          </motion.p>
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease, delay: 0.32 }} className='mt-10 flex flex-col gap-3 sm:flex-row'>
            <Link to='/app' className='group inline-flex h-14 items-center justify-center gap-3 rounded-full bg-fg px-8 text-lg font-semibold text-ink transition-transform active:scale-[0.97]'>
              <Fingerprint className='size-5 transition-transform duration-500 group-hover:rotate-[360deg]' strokeWidth={1.8} /> Create a wallet
            </Link>
            <Link to='/developers' className='inline-flex h-14 items-center justify-center gap-2 rounded-full px-6 text-lg font-medium text-dim hover:text-fg'>
              For developers <ArrowUpRight className='size-5' />
            </Link>
          </motion.div>
        </div>

        <motion.div style={{ y: eyeY }} initial={{ opacity: 0, scale: 0.7, rotate: -8 }} animate={{ opacity: 1, scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 90, damping: 14, delay: 0.15 }} className='relative mx-auto w-full max-w-[240px] sm:max-w-[340px] lg:max-w-[420px]'>
          <WatchingKeyhole className='relative w-full drop-shadow-[0_30px_40px_rgb(0_0_0/0.18)]' />
        </motion.div>
      </header>

      {/* Live strip */}
      <div className='border-y border-line bg-panel'>
        <div className={cx(wrap, 'flex flex-wrap items-center gap-x-10 gap-y-3 py-5 text-sm')}>
          <span className='flex items-center gap-2'>
            <span className='relative flex size-2'>
              <span className='absolute inset-0 animate-ping rounded-full bg-mint opacity-60' />
              <span className='relative size-2 rounded-full bg-mint' />
            </span>
            Live on Stellar mainnet
          </span>
          <span className='text-dim'>
            Solana slot <span className='font-mono text-fg tabular-nums'>{slot ? slot.toLocaleString() : '—'}</span>
          </span>
          <span className='text-dim'>
            SOL <span className='font-mono text-fg tabular-nums'>{price ? `${fmtUsd(price)} USDC` : '—'}</span>{' '}
            <Link to='/coingecko' className='underline underline-offset-2 hover:text-fg'>
              via CoinGecko
            </Link>
          </span>
          <span className='text-dim'>Seed phrases to write down: <span className='font-semibold text-fg'>none</span></span>
        </div>
      </div>

      {/* Hold to approve */}
      <section id='how' className={cx(wrap, 'grid scroll-mt-24 gap-14 py-24 sm:py-32 xl:grid-cols-[0.8fr_1.2fr] xl:items-center')}>
        <div>
          <motion.h2 {...rise} className='font-display text-4xl leading-[1.02] font-bold tracking-[-0.03em] text-balance sm:text-6xl'>
            One touch. Five checks on{'\u2011'}chain.
          </motion.h2>
          <motion.p {...rise} className='mt-5 max-w-xl text-lg leading-relaxed text-dim'>
            A passing signature isn’t enough. Klyro’s on-chain account checks what you signed, where, and that it was really you. Press and hold the button to see it.
          </motion.p>
        </div>
        <motion.div {...rise} className='card p-6 sm:p-10'>
          <HoldToApprove />
        </motion.div>
      </section>

      {/* Features index */}
      <section id='features' className='scroll-mt-24 border-t border-line'>
        <div className={cx(wrap, 'py-16 sm:py-32')}>
          <motion.h2 {...rise} className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>
            What’s inside
          </motion.h2>
          <ul className='mt-12 border-t border-line' onMouseLeave={() => setHover(null)}>
            {features.map((f, i) => (
              <motion.li
                key={f.name}
                initial={{ opacity: 0 }}
                whileInView={{ opacity: 1 }}
                viewport={{ once: true }}
                transition={{ delay: i * 0.05 }}
                onMouseEnter={() => setHover(i)}
                className='grid gap-2 border-b border-line py-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] sm:items-center sm:gap-10 sm:py-8'
              >
                <span className='relative w-fit font-display text-3xl font-semibold tracking-tight sm:text-5xl'>
                  <span
                    aria-hidden
                    className={cx('absolute inset-x-[-0.1em] bottom-[0.1em] h-[0.38em] origin-left -rotate-1 rounded-sm bg-acid transition-transform duration-500 ease-out', hover === i ? 'scale-x-100' : 'scale-x-0')}
                  />
                  <span className='relative'>{f.name}</span>
                </span>
                <span className={cx('text-lg leading-relaxed transition-colors duration-300', hover === null || hover === i ? 'text-fg' : 'text-faint')}>{f.body}</span>
              </motion.li>
            ))}
          </ul>
        </div>
      </section>

      {/* Compare */}
      <section className={cx(wrap, 'py-16 sm:py-32')}>
        <motion.h2 {...rise} className='max-w-3xl font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>
          Next to a seed{'\u2011'}phrase wallet
        </motion.h2>
        <motion.ul {...rise} className='mt-10 space-y-3 md:hidden'>
          {compare.map(([k, a, b]) => (
            <li key={k} className='card p-5'>
              <p className='font-display text-lg font-semibold'>{k}</p>
              <p className='mt-3 flex gap-2.5 text-dim'>
                <X className='mt-1 size-4 shrink-0 text-bad' strokeWidth={2.5} />
                <span className='line-through decoration-line-strong'>{a}</span>
              </p>
              <p className='mt-2 flex gap-2.5'>
                <Check className='mt-1 size-4 shrink-0 text-mint' strokeWidth={2.5} />
                {b}
              </p>
            </li>
          ))}
        </motion.ul>
        <motion.div {...rise} className='mt-12 hidden md:block'>
          <table className='w-full text-left'>
            <thead>
              <tr className='border-b-2 border-fg'>
                <th className='w-1/4 py-4 pr-6 text-sm font-medium text-dim' />
                <th className='py-4 pr-6 font-display text-lg font-semibold text-dim'>Seed-phrase wallet</th>
                <th className='py-4 font-display text-lg font-semibold'>
                  <span className='rounded-md bg-acid px-2 py-0.5 text-on-acid'>Klyro</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {compare.map(([k, a, b]) => (
                <tr key={k} className='border-b border-line'>
                  <td className='py-5 pr-6 font-medium'>{k}</td>
                  <td className='py-5 pr-6 text-dim'>
                    <span className='flex gap-2.5'>
                      <X className='mt-1 size-4 shrink-0 text-bad' strokeWidth={2.5} />
                      {a}
                    </span>
                  </td>
                  <td className='py-5'>
                    <span className='flex gap-2.5'>
                      <Check className='mt-1 size-4 shrink-0 text-mint' strokeWidth={2.5} />
                      {b}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </motion.div>
      </section>

      <OneName />

      {/* Naira band */}
      <section className={cx(wrap, 'pb-16 sm:pb-32')}>
        <motion.div {...rise} className='theme-dark grid overflow-hidden rounded-[28px] bg-panel text-fg sm:rounded-[32px] lg:grid-cols-2'>
          <div className='p-6 sm:p-12'>
            <h2 className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl'>
              Naira in.
              <br />
              <span className='text-acid'>USDC out.</span>
            </h2>
            <p className='mt-5 max-w-md text-lg leading-relaxed text-dim'>
              Pay by bank transfer and get USDC in your wallet. Cash out to any Nigerian bank. Pay for airtime, data, electricity and TV from the same balance.
            </p>
            <Link to='/app/buy' className='mt-8 inline-flex h-12 items-center gap-2 rounded-full bg-acid px-6 font-semibold text-on-acid hover:bg-acid-hi'>
              See how it works <ArrowRight className='size-4' />
            </Link>
          </div>
          <div className='relative flex items-center justify-center border-t border-line p-6 sm:p-12 lg:border-t-0 lg:border-l'>
            <div className='w-full max-w-sm space-y-3'>
              {[
                ['Buy with naira', 'Bank transfer to the account shown'],
                ['Cash out', 'Any Nigerian bank, name checked first'],
                ['Bills and airtime', 'Airtime, data, electricity and TV'],
              ].map(([t, d], i) => (
                <motion.div
                  key={t}
                  initial={{ opacity: 0, x: 30 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  transition={{ delay: 0.15 + i * 0.12, duration: 0.6, ease }}
                  className='rounded-2xl border border-line bg-raise p-4'
                >
                  <p className='font-semibold'>{t}</p>
                  <p className='text-sm text-dim'>{d}</p>
                </motion.div>
              ))}
              <p className='pt-2 text-xs text-faint'>Mainnet only; rolling out after regulatory review.</p>
            </div>
          </div>
        </motion.div>
      </section>

      {/* Developers */}
      <section className='border-t border-line'>
        <div className={cx(wrap, 'grid gap-12 py-16 sm:py-32 lg:grid-cols-[0.8fr_1.2fr] lg:items-center')}>
          <motion.div {...rise}>
            <h2 className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>Take naira in a few lines.</h2>
            <p className='mt-5 max-w-md text-lg leading-relaxed text-dim'>
              Your users pay by bank transfer and you receive USDC, with a signed webhook when it lands. One HTTP call to open an order.
            </p>
            <Link to='/developers' className='mt-8 inline-flex items-center gap-2 text-lg font-semibold underline decoration-line-strong decoration-[3px] underline-offset-[6px] hover:decoration-line-strong-ink'>
              Read the developer docs <ArrowRight className='size-5' />
            </Link>
          </motion.div>
          <motion.div {...rise}>
            <Snippet
              file='checkout.ts'
              code={`const r = await fetch('https://api.klyro.usestakesync.xyz/v1/connect/naira/orders', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-klyro-key': process.env.KLYRO_API_KEY },
  body: JSON.stringify({ customerRef: user.id, amountNgn: 5000, idempotencyKey: \`buy-\${order.id}\` }),
})
const { order } = await r.json()
// Show order.payTo: bank, account number and the exact amount
// You get USDC and a naira.order.delivered webhook when it's paid`}
            />
          </motion.div>
        </div>
      </section>

      {/* CoinGecko */}
      <section id='coingecko' className={cx(wrap, 'scroll-mt-24 border-t border-line py-16 sm:py-24')}>
        <div className='grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:items-center'>
          <div>
            <motion.h2 {...rise} className='max-w-xl font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl'>
              Real naira you can get out
            </motion.h2>
            <motion.p {...rise} className='mt-5 max-w-xl text-lg leading-relaxed text-dim'>
              A listed price is not money in your bank. Klyro estimates what selling a Solana token would really fetch, in naira, warns you about traps, and tells you if the money behind it starts draining. Built on the CoinGecko API.
            </motion.p>
            <motion.div {...rise} className='mt-7 flex flex-wrap gap-3'>
              <Link to='/coingecko' className='inline-flex h-12 items-center rounded-full bg-acid px-6 font-semibold text-on-acid'>
                See CoinGecko in Klyro
              </Link>
              <Link to='/solana' className='inline-flex h-12 items-center rounded-full border border-line px-6 font-medium'>
                Check a Solana token
              </Link>
            </motion.div>
          </div>
          <motion.ul {...rise} className='grid gap-3 sm:grid-cols-2'>
            {[
              ['Solana tokens', 'Any address, long-tail tokens included, priced from on-chain pools.'],
              ['Sell check', 'What a sale would really fetch, plus honeypot, mint and freeze flags.'],
              ['Balances in naira', 'Your wallet priced in dollars and naira, with price history.'],
              ['Network fees', 'Gas coin prices set what a fee costs, shown before you confirm.'],
            ].map(([t, d]) => (
              <li key={t} className='rounded-2xl bg-raise p-5'>
                <p className='font-display text-lg font-semibold'>{t}</p>
                <p className='mt-1 text-sm leading-relaxed text-dim'>{d}</p>
              </li>
            ))}
          </motion.ul>
        </div>
      </section>

      {/* Roadmap */}
      <section id='roadmap' className={cx(wrap, 'scroll-mt-24 border-t border-line py-16 sm:py-28')}>
        <motion.h2 {...rise} className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl'>
          Where it’s going
        </motion.h2>
        <div className='relative mt-14'>
          <div className='absolute top-[11px] right-0 left-0 hidden h-0.5 bg-line md:block' />
          <motion.div initial={{ scaleX: 0 }} whileInView={{ scaleX: 0.8 }} viewport={{ once: true }} transition={{ duration: 1.2, ease }} className='absolute top-[11px] right-0 left-0 hidden h-0.5 origin-left bg-acid-ink md:block' />
          <ol className='grid gap-8 md:grid-cols-5'>
            {phases.map((ph, i) => (
              <motion.li key={ph.p} initial={{ opacity: 0, y: 12 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: 0.2 + i * 0.1 }} className='relative'>
                <span className={cx('relative z-10 block size-6 rounded-full border-4 border-ink', ph.now ? 'bg-acid ring-4 ring-acid/30' : ph.done ? 'bg-acid-ink' : 'bg-line-strong')} />
                <p className='mt-4 text-sm text-dim'>
                  {ph.p}
                  {ph.now && <span className='ml-2 rounded-full bg-acid px-2 py-0.5 text-xs font-semibold text-on-acid'>Now</span>}
                  {ph.done && <span className='ml-2 rounded-full bg-raise px-2 py-0.5 text-xs font-semibold text-dim'>Done</span>}
                </p>
                <p className='mt-1 font-display text-xl font-semibold'>{ph.t}</p>
              </motion.li>
            ))}
          </ol>
        </div>
      </section>

      {/* CTA */}
      <section className={cx(wrap, 'pb-16 sm:pb-24')}>
        <motion.div {...rise} className='relative overflow-hidden rounded-[28px] bg-acid px-6 py-12 text-on-acid sm:rounded-[32px] sm:px-14 sm:py-20'>
          <div className='relative flex flex-col items-start gap-10 lg:flex-row lg:items-end lg:justify-between'>
            <h2 className='max-w-3xl font-display text-5xl leading-[1.05] font-bold tracking-[-0.04em] sm:text-7xl'>Your face is the password now.</h2>
            <Link to='/app' className='group inline-flex h-16 shrink-0 items-center gap-3 rounded-full bg-on-acid px-9 text-lg font-semibold text-acid transition-transform active:scale-[0.97]'>
              <Fingerprint className='size-6 transition-transform duration-500 group-hover:rotate-[360deg]' strokeWidth={1.8} /> Create a wallet
            </Link>
          </div>
        </motion.div>
      </section>

      <Footer />
    </div>
  )
}

const PAY_WITH = [
  ['BTC', 'Bitcoin'],
  ['ETH', 'Ethereum'],
  ['SOL', 'Solana'],
  ['USDT', 'Tron'],
  ['SUI', 'Sui'],
  ['USDC', 'Base'],
]

/** Klyro ID: the payment page anyone can open for a name, with a box to open one. */
function OneName() {
  const go = useNavigate()
  const [name, setName] = useState('')
  const clean = name.trim().toLowerCase().replace(/^@/, '').replace(/@klyro$/, '')
  return (
    <section id='klyro-id' className={cx(wrap, 'scroll-mt-24 pb-16 sm:pb-32')}>
      <div className='grid gap-10 lg:grid-cols-2 lg:items-center lg:gap-16'>
        <motion.div {...rise}>
          <h2 className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>One name. Any coin.</h2>
          <p className='mt-5 max-w-lg text-lg leading-relaxed text-dim'>
            Pick a name like victor@klyro and share its link. People pay it from the wallet they already have, with no Klyro account. Coins from other networks arrive as USDC on Stellar, minus a conversion fee they see first.
          </p>
          <Link to='/app/id' className='mt-8 inline-flex h-12 items-center gap-2 rounded-full bg-acid px-6 font-semibold text-on-acid hover:bg-acid-hi'>
            Get your Klyro ID <ArrowRight className='size-4' />
          </Link>
        </motion.div>
        <motion.div {...rise} className='card p-5 sm:p-8'>
          <p className='font-display text-lg font-semibold'>Pay with</p>
          <ul className='mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3'>
            {PAY_WITH.map(([symbol, network]) => (
              <li key={symbol} className='flex items-center gap-2.5 rounded-2xl bg-raise p-3'>
                <TokenLogo symbol={symbol!} network={network} className='size-8 shrink-0' />
                <span className='min-w-0'>
                  <span className='block font-medium'>{symbol}</span>
                  <span className='block truncate text-sm text-dim'>{network}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className='mt-4 flex items-center gap-2.5 rounded-2xl border border-line p-3'>
            <TokenLogo symbol='USDC' className='size-8 shrink-0' />
            <span>They receive USDC on Stellar</span>
            <NetworkLogo network='Stellar' className='ml-auto size-6 shrink-0' />
          </p>
          <form
            className='mt-5 flex flex-col gap-2 sm:flex-row'
            onSubmit={(e) => {
              e.preventDefault()
              if (clean) go(`/pay/@${encodeURIComponent(clean)}`)
            }}
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label='Klyro ID to pay'
              placeholder='name@klyro'
              autoCapitalize='none'
              autoComplete='off'
              spellCheck={false}
              className='h-12 min-w-0 shrink-0 rounded-full border sm:flex-1 border-line bg-transparent px-5 text-base outline-none focus:border-fg'
            />
            <button type='submit' disabled={!clean} className='h-12 rounded-full border border-line px-6 font-medium disabled:opacity-50'>
              Pay this ID
            </button>
          </form>
        </motion.div>
      </div>
    </section>
  )
}

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className={cx(wrap, 'flex flex-col gap-6 py-10 sm:flex-row sm:items-center sm:justify-between')}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-8">
          <Logo />
          <nav className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-dim">
            {[...links, { label: 'Changelog', href: '/changelog' }, { label: 'Transparency', href: '/transparency' }, { label: 'Brand', href: '/brand' }, { label: 'Terms', href: '/terms' }, { label: 'CoinGecko data', href: '/coingecko' }].map((l) => (
              <a key={l.label} href={l.href} className="hover:text-fg">
                {l.label}
              </a>
            ))}
          </nav>
        </div>
        <p className="text-sm text-dim">Live on Stellar mainnet. Solana coming soon. Not audited: keep amounts small.</p>
      </div>
    </footer>
  )
}
