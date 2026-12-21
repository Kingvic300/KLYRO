/**
 * Klyro Wrapped as a story: full-screen slides you tap through, one fact each, in big type on bold colour,
 * animated with GSAP and scored with small Web Audio sounds. Tap the right side for the next slide, the
 * left for the one before, hold to pause. Only in December on Home; the year page can play it any time.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { MessageCircle, Play, Sparkles, Volume2, VolumeX, X } from 'lucide-react'
import { useBackToClose } from '../lib/backToClose'
import { short, type Wrapped } from '../lib/stellar'
import { nameFor } from '../lib/payees'
import { fmtNgn } from '../lib/worth'
import { haptic } from '../lib/haptic'
import { setSoundOn, sound, soundOn } from '../lib/wrappedSound'

gsap.registerPlugin(useGSAP)

/** Wrapped season: December 1st to 31st, on the person's own calendar. */
export const wrappedSeason = (d = new Date()) => d.getMonth() === 11

const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const INITIAL = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D']
/** Dollars: cents under $1,000, whole dollars above, so big numbers stay big. */
const usd = (n: number) => `$${n.toLocaleString('en-US', n >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const whole = (n: number) => Math.round(n).toLocaleString('en-US')
const who = (a: string) => nameFor(a) ?? short(a)
const SLIDE_S = 6
const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Each slide's colours: Klyro's persimmon, graphite, forest, paper and rust. */
const THEMES = [
  { bg: '#ff5b2e', fg: '#160a05', soft: 'rgba(22,10,5,0.62)' },
  { bg: '#121212', fg: '#ff6a40', soft: 'rgba(255,255,255,0.62)' },
  { bg: '#0d5440', fg: '#f6efe4', soft: 'rgba(246,239,228,0.68)' },
  { bg: '#f3ece2', fg: '#141414', soft: 'rgba(20,20,20,0.58)' },
  { bg: '#6e1f10', fg: '#ffd5c6', soft: 'rgba(255,213,198,0.7)' },
]
type Theme = (typeof THEMES)[number]

type Count = { value: number; kind: 'usd' | 'int' }
type Slide = {
  kicker: string
  /** Big words, one string per line; or a number that counts up. */
  lines?: string[]
  count?: Count
  line?: string
  pill?: string
  months?: number[]
  busiest?: number
  /** A ranking, largest first: each place smaller than the one above, with a bar against number one. */
  ranks?: { name: string; usd: number; count: number }[]
  layout: 0 | 1 | 2 | 3 | 4
}

/** The slides for a year; facts that are empty are skipped rather than shown as zero. */
function slidesFor(w: Wrapped, naira: { start: number; end: number } | null): Slide[] {
  const s: Slide[] = [{ kicker: 'Klyro Wrapped', lines: [String(w.year)], line: 'Your year in money. Tap to go on, hold to pause.', layout: 0 }]
  if (w.receivedCount)
    s.push({ kicker: 'Money in', count: { value: w.receivedUsd, kind: 'usd' }, line: `came in over ${w.receivedCount} payment${w.receivedCount === 1 ? '' : 's'}.`, layout: 1 })
  if (w.sentCount) s.push({ kicker: 'Money out', count: { value: w.sentUsd, kind: 'usd' }, line: `went out in ${w.sentCount} payment${w.sentCount === 1 ? '' : 's'}, bills and cash-outs.`, layout: 2 })
  if (w.people) s.push({ kicker: 'People you paid', count: { value: w.people, kind: 'int' }, line: `different ${w.people === 1 ? 'person' : 'people'} got money from you this year.`, layout: 3 })
  const top = w.topRecipients[0]
  if (top) {
    s.push({
      kicker: 'Who you sent the most to',
      ranks: w.topRecipients.slice(0, 5).map((r) => ({ name: who(r.address), usd: r.usd, count: r.count })),
      layout: 1,
    })
  }
  const senders = w.topSenders ?? (w.topSender ? [w.topSender] : [])
  if (senders.length)
    s.push({
      kicker: 'Who sent you the most',
      ranks: senders.slice(0, 5).map((r) => ({ name: who(r.address), usd: r.usd, count: r.count })),
      layout: 3,
    })
  if (w.busiestMonth) s.push({ kicker: 'Your busiest month', lines: [LONG[w.busiestMonth.month]], line: `${w.busiestMonth.count} payments and swaps.`, months: w.months.map((m) => m.count), busiest: w.busiestMonth.month, layout: 4 })
  if (w.biggest)
    s.push({ kicker: 'Your biggest payment', count: { value: w.biggest.usd, kind: 'usd' }, line: `${Number(w.biggest.amount).toLocaleString()} ${w.biggest.asset} on ${new Date(w.biggest.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}.`, layout: 0 })
  if (w.swaps) s.push({ kicker: 'Swaps', count: { value: w.swaps, kind: 'int' }, line: 'times you changed one coin for another.', layout: 1 })
  if (naira) {
    const change = ((naira.end - naira.start) / naira.start) * 100
    s.push({
      kicker: 'The naira this year',
      lines: [fmtNgn(naira.start).replace(/\.\d+$/, ''), `→ ${fmtNgn(naira.end).replace(/\.\d+$/, '')}`],
      line: change >= 0 ? `$1 cost ${Math.abs(change).toFixed(1)}% more naira. Dollars you held kept their value.` : `$1 cost ${Math.abs(change).toFixed(1)}% less naira by year end.`,
      layout: 2,
    })
  }
  return s
}

/** Big soft shapes behind the words, a different arrangement on each layout. */
const SHAPES: React.CSSProperties[][] = [
  [{ width: '95cqw', height: '95cqw', right: '-40cqw', top: '-25cqw', borderRadius: '50%' }, { width: '45cqw', height: '45cqw', left: '-15cqw', bottom: '12%', borderRadius: '50%' }],
  [{ width: '160cqw', height: '38cqw', left: '-30cqw', top: '22%', borderRadius: '999px' }, { width: '160cqw', height: '38cqw', left: '-20cqw', bottom: '8%', borderRadius: '999px' }],
  [{ width: '70cqw', height: '70cqw', left: '-25cqw', top: '-12cqw', borderRadius: '50%' }, { width: '60cqw', height: '60cqw', right: '-20cqw', bottom: '-10cqw', borderRadius: '30%' }],
  [{ width: '38cqw', height: '130cqw', right: '6cqw', top: '-15cqw', borderRadius: '999px' }, { width: '38cqw', height: '130cqw', right: '50cqw', top: '30cqw', borderRadius: '999px' }],
  [{ width: '130cqw', height: '130cqw', left: '15cqw', bottom: '-85cqw', borderRadius: '50%' }],
]
const SHAPE_ROT = [0, -16, 0, 22, 0]

/** One slide, animated in with a GSAP timeline when it mounts. */
function SlideView({ s, theme }: { s: Slide; theme: Theme }) {
  const root = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      const quick = reduced()
      const d = (n: number) => (quick ? 0.01 : n)
      const tl = gsap.timeline({ defaults: { ease: 'expo.out', duration: d(1) } })
      tl.from('.k-shape', { scale: 0.3, opacity: 0, rotate: '-=40', duration: d(1.4), stagger: 0.12 }, 0)
        .from('.k-kicker', { yPercent: 120, opacity: 0 }, 0.1)
        .from('.k-word', { yPercent: 110, rotate: 4, stagger: 0.08, duration: d(1.1) }, 0.2)
      if (s.months) tl.from('.k-bar', { scaleY: 0, transformOrigin: '50% 100%', stagger: 0.04, duration: d(0.7), ease: 'back.out(1.6)' }, 0.35)
      if (s.line) tl.from('.k-line', { y: 24, opacity: 0, duration: d(0.8) }, 0.55)
      if (s.ranks?.length)
        tl.from('.k-rank', { y: 40, opacity: 0, stagger: 0.16, duration: d(0.9) }, 0.2).from('.k-rankbar', { scaleX: 0, transformOrigin: '0 50%', stagger: 0.16, duration: d(1.2), ease: 'power3.out' }, 0.45)
      if (s.pill) tl.from('.k-pill', { scale: 0.6, opacity: 0, ease: 'back.out(2)', duration: d(0.7) }, 0.75)
      // The number counts up from zero while it rises.
      const el = root.current?.querySelector<HTMLElement>('.k-count')
      if (el && s.count) {
        const c = s.count
        const n = { v: 0 }
        const fmt = (v: number) => (c.kind === 'usd' ? usd(v) : whole(v))
        if (!quick) {
          el.textContent = fmt(0)
          tl.to(n, { v: c.value, duration: 1.6, ease: 'power3.out', onUpdate: () => void (el.textContent = fmt(n.v)) }, 0.25)
        }
      }
      // The shapes keep drifting slowly for as long as the slide shows.
      if (!quick) gsap.to('.k-shape', { y: '+=14', x: '-=8', rotate: '+=6', duration: 3.2, ease: 'sine.inOut', yoyo: true, repeat: -1, stagger: 0.4, delay: 1.2 })
    },
    { scope: root },
  )
  const finalText = s.count ? (s.count.kind === 'usd' ? usd(s.count.value) : whole(s.count.value)) : ''
  // Long numbers and words step down a size so they stay on one line in the frame.
  const longest = s.count ? finalText.length : Math.max(...(s.lines ?? ['']).map((l) => l.length))
  // A heavy display glyph is about 0.78em wide; the text block is 84cqw wide.
  const size = `${Math.min(28, 84 / (Math.max(1, longest) * 0.78)).toFixed(1)}cqw`
  return (
    <div ref={root} className="absolute inset-0">
      {SHAPES[s.layout].map((st, k) => (
        <span key={k} aria-hidden className="k-shape absolute" style={{ ...st, background: theme.fg, opacity: 0.13, rotate: `${SHAPE_ROT[s.layout]}deg` }} />
      ))}
      <div className="relative flex h-full flex-col justify-center px-[8cqw] pb-[12%]">
        <p className="overflow-hidden">
          <span className="k-kicker block text-[3.6cqw] font-bold tracking-[0.2em] uppercase" style={{ color: theme.soft }}>
            {s.kicker}
          </span>
        </p>
        <div className="mt-[3cqw] font-display leading-[0.92] font-extrabold tracking-[-0.04em] tabular-nums" style={{ fontSize: size }}>
          {s.count ? (
            <span className="block overflow-hidden pb-[0.06em]">
              <span className="k-word k-count block whitespace-nowrap">{finalText}</span>
            </span>
          ) : (
            s.lines?.map((l) => (
              <span key={l} className="block overflow-hidden pb-[0.06em]">
                <span className="k-word block whitespace-nowrap">{l}</span>
              </span>
            ))
          )}
        </div>
        {s.months && (
          <div className="mt-[6cqw] flex h-[22cqw] items-end gap-[1.4cqw]" aria-hidden>
            {s.months.map((c, m) => {
              const max = Math.max(1, ...s.months!)
              return (
                <span key={m} className="flex flex-1 flex-col items-center gap-[1.2cqw]">
                  <span className="k-bar block w-full rounded-full" style={{ height: `${Math.max(3, (c / max) * 18)}cqw`, background: theme.fg, opacity: m === s.busiest ? 1 : 0.28 }} />
                  <span className="text-[2.6cqw] font-bold" style={{ color: theme.soft }}>
                    {INITIAL[m]}
                  </span>
                </span>
              )
            })}
          </div>
        )}
        {s.line && (
          <p className="k-line mt-[5cqw] max-w-[78cqw] text-[5cqw] leading-snug font-semibold" style={{ color: theme.soft }}>
            {s.line}
          </p>
        )}
        {!!s.ranks?.length && (
          <ol className="mt-[5cqw] space-y-[3.5cqw]">
            {s.ranks.map((r, k) => {
              // Number one is the headline; each place after it is a step smaller.
              const size = [9.5, 7, 5.6, 4.8, 4.8][k]
              return (
                <li key={k} className="k-rank">
                  <div className="flex items-baseline gap-[2.5cqw]" style={{ fontSize: `${size}cqw` }}>
                    <span className="shrink-0 font-display font-extrabold tabular-nums" style={{ color: theme.soft }}>
                      {k + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-display leading-tight font-extrabold tracking-[-0.02em]">{r.name}</span>
                  </div>
                  <div className="mt-[1.4cqw] flex items-center gap-[2.5cqw] text-[3.6cqw] font-semibold tabular-nums" style={{ color: theme.soft }}>
                    <span className="h-[1.6cqw] min-w-[2cqw] flex-none overflow-hidden rounded-full" style={{ width: `${Math.max(4, (r.usd / s.ranks![0].usd) * 52)}cqw` }}>
                      <span className="k-rankbar block size-full rounded-full" style={{ background: theme.fg, opacity: k === 0 ? 1 : 0.5 }} />
                    </span>
                    <span className="truncate">
                      {usd(r.usd)}, {r.count} time{r.count === 1 ? '' : 's'}
                    </span>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
        {s.pill && (
          <p className="k-pill mt-[4cqw] inline-flex w-fit max-w-full items-center truncate rounded-full px-[4.5cqw] py-[2.2cqw] text-[4.6cqw] font-bold" style={{ background: theme.fg, color: theme.bg }}>
            {s.pill}
          </p>
        )}
      </div>
    </div>
  )
}

/** The last slide: the year on one card, to screenshot or share. */
function Summary({ w, theme, share, onClose }: { w: Wrapped; theme: Theme; share: string; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      const d = (n: number) => (reduced() ? 0.01 : n)
      gsap
        .timeline({ defaults: { ease: 'expo.out', duration: d(0.9) } })
        .from('.k-card', { y: 60, rotate: -4, opacity: 0, duration: d(1.1) })
        .from('.k-stat', { y: 20, opacity: 0, stagger: 0.08 }, 0.3)
        .from('.k-act', { y: 16, opacity: 0, stagger: 0.08 }, 0.6)
    },
    { scope: root },
  )
  const rows = [
    ['Money in', usd(w.receivedUsd)],
    ['Money out', usd(w.sentUsd)],
    ['People paid', whole(w.people)],
    ['Busiest month', w.busiestMonth ? LONG[w.busiestMonth.month].slice(0, 3) : '—'],
  ]
  const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onPointerUp: (e: React.PointerEvent) => e.stopPropagation() }
  return (
    <div ref={root} className="relative flex h-full flex-col justify-center gap-[5cqw] px-[6cqw] pt-16 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <div className="k-card rounded-[6cqw] p-[6cqw]" style={{ background: theme.fg, color: theme.bg }}>
        <div className="flex items-center justify-between">
          <p className="text-[3.4cqw] font-bold tracking-[0.2em] uppercase opacity-70">Klyro Wrapped</p>
          <Sparkles className="size-[5cqw] opacity-70" />
        </div>
        <p className="mt-[2cqw] font-display text-[20cqw] leading-none font-extrabold tracking-[-0.04em]">{w.year}</p>
        <dl className="mt-[6cqw] grid grid-cols-2 gap-x-[5cqw] gap-y-[5cqw]">
          {rows.map(([k, v]) => (
            <div key={k} className="k-stat min-w-0">
              <dt className="text-[3cqw] font-bold tracking-wide uppercase opacity-60">{k}</dt>
              <dd className="mt-[1cqw] truncate font-display text-[6.5cqw] font-extrabold tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex flex-col gap-2" {...stop}>
        <a href={`https://wa.me/?text=${encodeURIComponent(share)}`} target="_blank" rel="noreferrer" className="k-act inline-flex h-12 items-center justify-center gap-2 rounded-full text-sm font-bold" style={{ background: theme.fg, color: theme.bg }}>
          <MessageCircle className="size-4" /> Share on WhatsApp
        </a>
        <button onClick={onClose} className="k-act h-12 rounded-full text-sm font-bold" style={{ background: 'rgba(127,127,127,0.18)' }}>
          Done
        </button>
        <p className="k-act text-center text-xs" style={{ color: theme.soft }}>
          The message says how many payments you made and your busiest month, never amounts or who you paid.
        </p>
      </div>
    </div>
  )
}

export function WrappedStory({ w, naira, onClose }: { w: Wrapped; naira: { start: number; end: number } | null; onClose: () => void }) {
  const slides = slidesFor(w, naira)
  const total = slides.length + 1 // the summary closes the story
  const [i, setI] = useState(0)
  const [muted, setMuted] = useState(() => !soundOn())
  const last = i === total - 1
  const frame = useRef<HTMLDivElement>(null)
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  const timer = useRef<gsap.core.Tween | null>(null)
  const held = useRef(false)
  useBackToClose(true, onClose)

  const go = useCallback(
    (d: number) => {
      setI((x) => Math.min(total - 1, Math.max(0, x + d)))
      haptic()
    },
    [total],
  )

  // Sound: the pad under the whole story, a note for each slide, a chord at the end.
  useEffect(() => {
    sound.startPad()
    return () => sound.stopPad()
  }, [])
  useEffect(() => {
    if (last) sound.finale()
    else sound.slide(i)
  }, [i, last])

  // The colour of each slide, eased from the one before; the bars before it full, after it empty.
  const theme = THEMES[i % THEMES.length]
  useGSAP(
    () => {
      gsap.to(frame.current, { backgroundColor: theme.bg, color: theme.fg, duration: reduced() ? 0 : 0.6, ease: 'power2.out' })
      bars.current.forEach((b, n) => b && gsap.set(b, { scaleX: n < i || (last && n === i) ? 1 : 0 }))
      timer.current?.kill()
      timer.current = null
      const b = bars.current[i]
      if (!b || last) return
      timer.current = gsap.fromTo(b, { scaleX: 0 }, { scaleX: 1, duration: SLIDE_S, ease: 'none', paused: held.current, onComplete: () => go(1) })
    },
    { dependencies: [i], scope: frame },
  )

  const pause = (p: boolean) => {
    held.current = p
    if (p) timer.current?.pause()
    else timer.current?.resume()
  }
  useEffect(() => {
    const vis = () => pause(document.hidden)
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' || e.key === ' ') (e.preventDefault(), go(1))
      else if (e.key === 'ArrowLeft') go(-1)
    }
    document.addEventListener('visibilitychange', vis)
    window.addEventListener('keydown', k)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('visibilitychange', vis)
      window.removeEventListener('keydown', k)
      document.body.style.overflow = prev
    }
  }, [go, onClose])

  const toggleSound = () => {
    const on = muted
    setSoundOn(on)
    setMuted(!on)
    if (on) (sound.unlock(), sound.startPad())
    else sound.stopPad()
  }

  // A press shorter than this is a tap; longer is a hold that pauses.
  const down = useRef(0)
  const share = [
    `My ${w.year} on Klyro:`,
    `${w.receivedCount} payments in, ${w.sentCount} out.`,
    w.people ? `Paid ${w.people} ${w.people === 1 ? 'person' : 'people'}.` : '',
    w.busiestMonth ? `Busiest month: ${LONG[w.busiestMonth.month]}.` : '',
    'https://klyro.usestakesync.xyz',
  ]
    .filter(Boolean)
    .join(' ')
  const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onPointerUp: (e: React.PointerEvent) => e.stopPropagation() }

  return createPortal(
    <motion.div role="dialog" aria-modal="true" aria-label={`Your ${w.year} on Klyro`} className="fixed inset-0 z-[90] grid place-items-center bg-black/95" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      {/* A phone-shaped frame on wide screens, the whole screen on phones. Sizes inside follow the frame's width. */}
      <div
        ref={frame}
        className="@container relative h-full w-full touch-none overflow-hidden select-none sm:h-[min(92dvh,840px)] sm:w-auto sm:aspect-[9/16] sm:rounded-[32px] sm:shadow-2xl"
        style={{ backgroundColor: THEMES[0].bg, color: THEMES[0].fg }}
        onPointerDown={() => {
          down.current = Date.now()
          sound.unlock()
          pause(true)
        }}
        onPointerUp={(e) => {
          pause(false)
          if (Date.now() - down.current > 250) return
          const r = e.currentTarget.getBoundingClientRect()
          go(e.clientX - r.left < r.width * 0.3 ? -1 : 1)
        }}
        onPointerLeave={() => pause(false)}
      >
        {/* Fine grain over the colour, so flat fills feel printed rather than digital. */}
        <svg aria-hidden className="pointer-events-none absolute inset-0 z-[1] size-full opacity-[0.07] mix-blend-overlay">
          <filter id="k-grain">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch" />
          </filter>
          <rect width="100%" height="100%" filter="url(#k-grain)" />
        </svg>

        <div className="absolute inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-10 flex gap-1">
          {Array.from({ length: total }, (_, n) => (
            <span key={n} className="relative h-[3px] flex-1 overflow-hidden rounded-full">
              <span className="absolute inset-0 rounded-full opacity-30" style={{ background: 'currentColor' }} />
              <span ref={(el) => void (bars.current[n] = el)} className="absolute inset-0 origin-left rounded-full" style={{ background: 'currentColor', transform: 'scaleX(0)' }} />
            </span>
          ))}
        </div>
        <div className="absolute top-[max(1.6rem,calc(env(safe-area-inset-top)+0.9rem))] right-3 left-4 z-10 flex items-center justify-between" {...stop}>
          <span className="flex items-center gap-2 text-sm font-bold">
            <span className="grid size-7 place-items-center rounded-full" style={{ background: 'currentColor' }}>
              <Sparkles className="size-3.5" style={{ color: theme.bg }} />
            </span>
            Wrapped {w.year}
          </span>
          <span className="flex gap-1">
            <button onClick={toggleSound} aria-label={muted ? 'Turn sound on' : 'Turn sound off'} aria-pressed={!muted} className="grid size-10 place-items-center rounded-full" style={{ background: 'rgba(127,127,127,0.18)' }}>
              {muted ? <VolumeX className="size-[18px]" /> : <Volume2 className="size-[18px]" />}
            </button>
            <button onClick={onClose} aria-label="Close" className="grid size-10 place-items-center rounded-full" style={{ background: 'rgba(127,127,127,0.18)' }}>
              <X className="size-5" />
            </button>
          </span>
        </div>

        {last ? <Summary key="summary" w={w} theme={theme} share={share} onClose={onClose} /> : <SlideView key={i} s={slides[i]} theme={theme} />}
      </div>
    </motion.div>,
    document.body,
  )
}

/** Home, December only: the year is ready. Opens the story on the year page. Hidden for the year once dismissed. */
export function WrappedBanner() {
  const year = new Date().getFullYear()
  const key = `klyro.wrappedHidden.${year}`
  const [hidden, setHidden] = useState(() => localStorage.getItem(key) === '1')
  if (!wrappedSeason() || hidden) return null
  return (
    <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="rounded-[22px] bg-acid text-on-acid lg:col-span-3">
      <div className="flex items-center gap-3 py-3 pr-2 pl-4 sm:gap-4 sm:py-4 sm:pr-3 sm:pl-5">
        <span className="hidden size-10 shrink-0 place-items-center rounded-2xl bg-black/15 sm:grid">
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-[15px] leading-snug font-bold sm:text-lg">Your {year} Wrapped is here</p>
          <p className="truncate text-xs opacity-80 sm:text-sm">
            Your year in money<span className="hidden sm:inline">, one slide at a time. Here until December 31</span>.
          </p>
        </div>
        <Link to="/app/wrapped?play=1" onClick={() => sound.unlock()} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-black px-3.5 text-sm font-semibold text-white sm:h-10 sm:px-4">
          <Play className="size-3.5 fill-current" /> Play
        </Link>
        <button
          onClick={() => (localStorage.setItem(key, '1'), setHidden(true))}
          aria-label="Hide until next December"
          title="Hide until next December"
          className="grid size-9 shrink-0 place-items-center rounded-full hover:bg-black/10"
        >
          <X className="size-4" />
        </button>
      </div>
    </motion.div>
  )
}
