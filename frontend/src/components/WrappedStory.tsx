/**
 * Klyro Wrapped as a story: full-screen slides you tap through, one fact each, big type on bold colour.
 * Tap the right side for the next slide, the left for the one before, hold to pause. Only in December
 * on Home; the year page can play it any time.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { MessageCircle, Play, Sparkles, X } from 'lucide-react'
import { AnimatedNumber } from './ui'
import { useBackToClose } from '../lib/backToClose'
import { short, type Wrapped } from '../lib/stellar'
import { nameFor } from '../lib/payees'
import { fmtNgn } from '../lib/worth'
import { haptic } from '../lib/haptic'

/** Wrapped season: December 1st to 31st, on the person's own calendar. */
export const wrappedSeason = (d = new Date()) => d.getMonth() === 11

const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const whole = (n: number) => Math.round(n).toLocaleString('en-US')
const who = (a: string) => nameFor(a) ?? short(a)
const SLIDE_MS = 5500

/** Each slide's colours: Klyro's persimmon, graphite, forest, paper and rust. */
const THEMES = [
  { bg: '#ff5b2e', fg: '#1a0d08', soft: 'rgba(26,13,8,0.65)' },
  { bg: '#151515', fg: '#ff5b2e', soft: 'rgba(255,255,255,0.65)' },
  { bg: '#0f5a43', fg: '#f6efe4', soft: 'rgba(246,239,228,0.7)' },
  { bg: '#f3ece2', fg: '#151515', soft: 'rgba(21,21,21,0.6)' },
  { bg: '#7a2414', fg: '#ffd9cc', soft: 'rgba(255,217,204,0.7)' },
]

type Slide = { kicker: string; big: ReactNode; line?: ReactNode; shape: number }

/** The slides for a year; facts that are empty are skipped rather than shown as zero. */
function slidesFor(w: Wrapped, naira: { start: number; end: number } | null): Slide[] {
  const s: Slide[] = [{ kicker: 'Klyro Wrapped', big: <>Your {w.year}<br />in money</>, line: 'Tap to start. Hold to pause.', shape: 0 }]
  if (w.receivedCount)
    s.push({ kicker: 'Money in', big: <AnimatedNumber value={w.receivedUsd} format={usd} />, line: `across ${w.receivedCount} payment${w.receivedCount === 1 ? '' : 's'}.${w.topSender ? ` ${who(w.topSender.address)} sent you the most.` : ''}`, shape: 1 })
  if (w.sentCount)
    s.push({ kicker: 'Money out', big: <AnimatedNumber value={w.sentUsd} format={usd} />, line: `in ${w.sentCount} payment${w.sentCount === 1 ? '' : 's'}, bills and cash-outs.`, shape: 2 })
  if (w.people) {
    const top = w.topRecipients[0]
    s.push({ kicker: 'People you paid', big: <AnimatedNumber value={w.people} format={whole} />, line: top ? `Your number one: ${who(top.address)}, ${top.count} time${top.count === 1 ? '' : 's'}.` : undefined, shape: 3 })
  }
  if (w.busiestMonth) s.push({ kicker: 'Your busiest month', big: LONG[w.busiestMonth.month], line: `${w.busiestMonth.count} payments and swaps.`, shape: 4 })
  if (w.biggest)
    s.push({ kicker: 'Your biggest payment', big: <AnimatedNumber value={w.biggest.usd} format={usd} />, line: `${Number(w.biggest.amount).toLocaleString()} ${w.biggest.asset} on ${new Date(w.biggest.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}.`, shape: 0 })
  if (w.swaps) s.push({ kicker: 'Swaps', big: <AnimatedNumber value={w.swaps} format={whole} />, line: 'times you changed one coin for another.', shape: 1 })
  if (naira) {
    const change = ((naira.end - naira.start) / naira.start) * 100
    s.push({ kicker: 'The naira this year', big: <>{fmtNgn(naira.start)}<br />→ {fmtNgn(naira.end)}</>, line: change >= 0 ? `$1 cost ${Math.abs(change).toFixed(1)}% more naira. Dollars you held kept their value.` : `$1 cost ${Math.abs(change).toFixed(1)}% less naira by year end.`, shape: 2 })
  }
  return s
}

/** Big soft shapes behind the words, different on each slide. */
function Shapes({ n, color }: { n: number; color: string }) {
  const common = { position: 'absolute' as const, background: color, opacity: 0.14, borderRadius: '9999px' }
  const sets = [
    [{ width: '80vmin', height: '80vmin', right: '-30vmin', top: '-20vmin' }, { width: '40vmin', height: '40vmin', left: '-10vmin', bottom: '8vmin' }],
    [{ width: '120vmin', height: '30vmin', left: '-20vmin', top: '30%', rotate: '-18deg' }],
    [{ width: '60vmin', height: '60vmin', left: '-20vmin', top: '-10vmin' }, { width: '50vmin', height: '50vmin', right: '-15vmin', bottom: '-10vmin' }],
    [{ width: '30vmin', height: '90vmin', right: '10vmin', top: '-10vmin', rotate: '24deg' }],
    [{ width: '100vmin', height: '100vmin', left: '20%', bottom: '-60vmin' }],
  ]
  return (
    <>
      {sets[n % sets.length].map((st, i) => (
        <motion.span key={i} aria-hidden style={{ ...common, ...st }} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 0.14 }} transition={{ duration: 0.9, delay: i * 0.1, ease: [0.22, 1, 0.36, 1] }} />
      ))}
    </>
  )
}

export function WrappedStory({ w, naira, onClose }: { w: Wrapped; naira: { start: number; end: number } | null; onClose: () => void }) {
  const slides = slidesFor(w, naira)
  const total = slides.length + 1 // the summary closes the story
  const [i, setI] = useState(0)
  const [paused, setPaused] = useState(false)
  const [progress, setProgress] = useState(0)
  useBackToClose(true, onClose)
  const last = i === total - 1
  const go = useCallback(
    (d: number) => {
      setProgress(0)
      setI((x) => {
        const n = x + d
        if (n >= total) return x
        return Math.max(0, n)
      })
      haptic()
    },
    [total],
  )
  // Advance on a timer, paused while held and on the summary.
  const raf = useRef(0)
  useEffect(() => {
    if (paused || last) return
    let prev = performance.now()
    const tick = (t: number) => {
      const dt = t - prev
      prev = t
      setProgress((p) => {
        const n = p + dt / SLIDE_MS
        if (n >= 1) {
          queueMicrotask(() => go(1))
          return 1
        }
        return n
      })
      raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [paused, last, i, go])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' || e.key === ' ') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', k)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', k)
      document.body.style.overflow = prev
    }
  }, [go, onClose])

  // A press shorter than this is a tap; longer is a hold that pauses.
  const down = useRef(0)
  const theme = THEMES[i % THEMES.length]
  const share = [
    `My ${w.year} on Klyro:`,
    `${w.receivedCount} payments in, ${w.sentCount} out.`,
    w.people ? `Paid ${w.people} ${w.people === 1 ? 'person' : 'people'}.` : '',
    w.busiestMonth ? `Busiest month: ${LONG[w.busiestMonth.month]}.` : '',
    'https://klyro.usestakesync.xyz',
  ]
    .filter(Boolean)
    .join(' ')

  return createPortal(
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={`Your ${w.year} on Klyro`}
      className="fixed inset-0 z-[90] grid place-items-center bg-black"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      {/* A phone-shaped frame on wide screens, the whole screen on phones. */}
      <motion.div
        className="relative h-full w-full touch-none overflow-hidden select-none sm:h-[min(92dvh,820px)] sm:w-auto sm:aspect-[9/16] sm:rounded-[28px]"
        animate={{ backgroundColor: theme.bg, color: theme.fg }}
        transition={{ duration: 0.5 }}
        onPointerDown={() => ((down.current = Date.now()), setPaused(true))}
        onPointerUp={(e) => {
          setPaused(false)
          if (Date.now() - down.current > 250) return
          const r = e.currentTarget.getBoundingClientRect()
          go(e.clientX - r.left < r.width * 0.3 ? -1 : 1)
        }}
        onPointerLeave={() => setPaused(false)}
      >
        <div className="absolute inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-10 flex gap-1">
          {Array.from({ length: total }, (_, n) => (
            <span key={n} className="h-1 flex-1 overflow-hidden rounded-full" style={{ background: theme.soft, opacity: 0.35 }}>
              <span className="block h-full rounded-full" style={{ background: theme.fg, width: `${n < i ? 100 : n === i ? (last ? 100 : progress * 100) : 0}%` }} />
            </span>
          ))}
        </div>
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={onClose}
          aria-label="Close"
          className="absolute top-[max(1.75rem,calc(env(safe-area-inset-top)+1rem))] right-3 z-10 grid size-10 place-items-center rounded-full"
          style={{ background: 'rgba(0,0,0,0.18)' }}
        >
          <X className="size-5" />
        </button>

        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div key={i} className="absolute inset-0" initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -40 }} transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}>
            <Shapes n={last ? 3 : slides[i].shape} color={theme.fg} />
            {last ? (
              <Summary w={w} theme={theme} share={share} onClose={onClose} />
            ) : (
              <div className="relative flex h-full flex-col justify-center px-8 pb-16">
                <motion.p className="text-sm font-semibold tracking-[0.16em] uppercase" style={{ color: theme.soft }} initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.1 }}>
                  {slides[i].kicker}
                </motion.p>
                <motion.p className="mt-4 font-display text-[clamp(2.75rem,13vmin,5.5rem)] leading-[0.95] font-bold tracking-tight break-words tabular-nums" initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.2, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}>
                  {slides[i].big}
                </motion.p>
                {slides[i].line && (
                  <motion.p className="mt-5 max-w-xs text-lg leading-snug font-medium" style={{ color: theme.soft }} initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.55 }}>
                    {slides[i].line}
                  </motion.p>
                )}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
        {paused && !last && <p className="pointer-events-none absolute inset-x-0 bottom-8 text-center text-xs font-medium" style={{ color: theme.soft }}>Paused</p>}
      </motion.div>
    </motion.div>,
    document.body,
  )
}

/** The last slide: the year on one card, to screenshot or share. */
function Summary({ w, theme, share, onClose }: { w: Wrapped; theme: (typeof THEMES)[number]; share: string; onClose: () => void }) {
  const rows = [
    ['Money in', usd(w.receivedUsd)],
    ['Money out', usd(w.sentUsd)],
    ['People paid', whole(w.people)],
    ['Busiest month', w.busiestMonth ? LONG[w.busiestMonth.month] : '—'],
  ]
  const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onPointerUp: (e: React.PointerEvent) => e.stopPropagation() }
  return (
    <div className="relative flex h-full flex-col justify-center px-7 pb-[max(2rem,env(safe-area-inset-bottom))]">
      <p className="text-sm font-semibold tracking-[0.16em] uppercase" style={{ color: theme.soft }}>
        Klyro Wrapped
      </p>
      <p className="mt-2 font-display text-5xl font-bold tracking-tight">{w.year}</p>
      <dl className="mt-8 grid grid-cols-2 gap-x-5 gap-y-6">
        {rows.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs font-semibold tracking-wide uppercase" style={{ color: theme.soft }}>
              {k}
            </dt>
            <dd className="mt-1 truncate font-display text-2xl font-bold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-10 flex flex-col gap-2" {...stop}>
        <a href={`https://wa.me/?text=${encodeURIComponent(share)}`} target="_blank" rel="noreferrer" className="inline-flex h-12 items-center justify-center gap-2 rounded-full text-sm font-semibold" style={{ background: theme.fg, color: theme.bg }}>
          <MessageCircle className="size-4" /> Share on WhatsApp
        </a>
        <button onClick={onClose} className="h-12 rounded-full text-sm font-semibold" style={{ background: 'rgba(0,0,0,0.12)' }}>
          Done
        </button>
        <p className="mt-1 text-center text-xs" style={{ color: theme.soft }}>
          The message says how many payments you made and your busiest month, never amounts or who you paid.
        </p>
      </div>
    </div>
  )
}

/** Home, December only: the year is ready. Opens the story on the year page. Hidden for the year once dismissed. */
export function WrappedBanner() {
  const year = new Date().getFullYear()
  const key = `klyro.wrappedHidden.${year}`
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === '1')
  if (!wrappedSeason() || hidden) return null
  return (
    <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="relative overflow-hidden rounded-[24px] bg-acid text-on-acid lg:col-span-3">
      <span aria-hidden className="absolute -top-16 -right-10 size-48 rounded-full bg-black/10" />
      <span aria-hidden className="absolute -bottom-20 left-1/3 size-40 rounded-full bg-black/5" />
      <div className="relative flex items-center gap-4 p-4 sm:p-5">
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-black/15">
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg leading-tight font-bold">Your {year} Wrapped is here</p>
          <p className="text-sm opacity-80">Your year in money, one slide at a time. Here until December 31.</p>
        </div>
        <Link to="/app/wrapped?play=1" className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-black px-4 text-sm font-semibold text-white">
          <Play className="size-4 fill-current" /> Play
        </Link>
        <button
          onClick={() => (localStorage.setItem(key, '1'), setHidden(true))}
          aria-label="Hide until next December"
          title="Hide until next December"
          className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-black/10"
        >
          <X className="size-4" />
        </button>
      </div>
    </motion.div>
  )
}
