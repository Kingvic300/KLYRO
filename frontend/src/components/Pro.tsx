/**
 * Shared pieces that make every screen read the same way: a face for every person, one way
 * of showing money, a short vibration on the moments that matter, and pull to refresh.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from 'motion/react'
import { RefreshCw } from 'lucide-react'
import { cx, ease } from './ui'
import { haptic } from '../lib/haptic'
import { ngnParts } from '../lib/format'

export { haptic }

/* ------------------------------------------------------------------ avatar */

function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

/** Two letters for a name ("Tolu Ade" → TA, "@tolu" → TO), or two characters of an address. */
export function initials(name: string) {
  const n = name.replace(/^@/, '').trim()
  if (/^[GCM][A-Z2-7]{20,}$/.test(n)) return n.slice(1, 3)
  const words = n.split(/[\s._-]+/).filter(Boolean)
  return (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).toUpperCase()
}

/**
 * The same coloured circle for the same person every time, from their address or username.
 * Colours stay in a soft range so text on them is always readable.
 */
export function Avatar({ seed, name, size = 40, className, children }: { seed: string; name: string; size?: number; className?: string; children?: ReactNode }) {
  const h = hash(seed || name)
  const hue = h % 360
  const hue2 = (hue + 40 + ((h >> 9) % 60)) % 360
  return (
    <span
      aria-hidden
      className={cx('grid shrink-0 place-items-center rounded-full font-display font-semibold text-[#1a1a1f] select-none', className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: `linear-gradient(135deg, hsl(${hue} 78% 78%), hsl(${hue2} 72% 66%))` }}
    >
      {children ?? initials(name)}
    </span>
  )
}

/* ------------------------------------------------------------------ amount */

const SIZES = {
  sm: { main: 'text-sm', minor: 'text-[0.8em]', sub: 'text-[11px]' },
  md: { main: 'text-base', minor: 'text-[0.72em]', sub: 'text-xs' },
  lg: { main: 'text-3xl', minor: 'text-[0.55em]', sub: 'text-sm' },
  xl: { main: 'text-5xl sm:text-6xl', minor: 'text-[0.5em]', sub: 'text-sm' },
}

/**
 * Money, one way everywhere: naira first with the kobo smaller, figures that line up, a green
 * "+" for money in and nothing for money out, and the token amount as a quiet second line.
 */
export function Amount({ ngn, sub, dir, size = 'md', kobo = true, className, align = 'right', rolling = false }: { ngn: number | null; sub?: string; dir?: 'in' | 'out'; size?: keyof typeof SIZES; kobo?: boolean; className?: string; align?: 'left' | 'right' | 'center'; rolling?: boolean }) {
  const s = SIZES[size]
  const shown = useRolling(ngn, rolling)
  const [whole, minor] = shown === null ? ['—', ''] : ngnParts(shown)
  return (
    <span className={cx('inline-flex flex-col leading-tight', align === 'right' ? 'items-end' : align === 'center' ? 'items-center' : 'items-start', className)}>
      <span className={cx('font-display font-semibold tracking-tight tabular-nums', s.main, dir === 'in' && 'text-mint')}>
        {dir === 'in' && '+'}
        {ngn !== null && '₦'}
        {whole}
        {kobo && minor && <span className={cx('font-medium opacity-55', s.minor)}>.{minor}</span>}
      </span>
      {sub && <span className={cx('tabular-nums text-dim', s.sub)}>{sub}</span>}
    </span>
  )
}

/**
 * When `on`, the number counts from its last value to the new one instead of jumping: the first
 * value counts up from zero, later changes roll from where it was. Reduced motion jumps straight there.
 */
function useRolling(value: number | null, on: boolean) {
  const still = useReducedMotion()
  const mv = useMotionValue(0)
  const [shown, setShown] = useState<number | null>(on ? (value === null ? null : 0) : value)
  useMotionValueEvent(mv, 'change', (n) => setShown(n))
  useEffect(() => {
    if (!on || value === null || still) {
      mv.jump(value ?? 0)
      setShown(value)
      return
    }
    const c = animate(mv, value, { duration: Math.abs(value - mv.get()) < 1 ? 0.3 : 1.1, ease })
    return () => c.stop()
  }, [on, value, still, mv])
  return on ? shown : value
}

/* ------------------------------------------------------------------ empty art */

/** A small line drawing for empty states, in the theme's colours. */
export function EmptyArt({ kind = 'wallet' }: { kind?: 'wallet' | 'chart' | 'people' | 'receipt' }) {
  return (
    <svg viewBox="0 0 120 80" className="h-20 w-30" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx="60" cy="72" rx="42" ry="4" className="fill-[var(--k-raise)] stroke-none" />
      {kind === 'wallet' && (
        <>
          <rect x="28" y="22" width="64" height="42" rx="10" className="fill-[var(--k-panel)] text-line-strong" />
          <path d="M28 34h64" className="text-line-strong" />
          <rect x="70" y="40" width="22" height="14" rx="7" className="fill-[var(--k-accent)] text-[var(--k-accent)]" />
          <circle cx="78" cy="47" r="2.5" className="fill-[var(--k-panel)] stroke-none" />
        </>
      )}
      {kind === 'chart' && (
        <>
          <rect x="26" y="16" width="68" height="48" rx="10" className="fill-[var(--k-panel)] text-line-strong" />
          <path d="M36 52l12-12 10 8 16-18 10 6" className="text-[var(--k-accent-ink)]" strokeDasharray="3 4" />
          <circle cx="84" cy="36" r="3.5" className="fill-[var(--k-accent)] text-[var(--k-accent)]" />
        </>
      )}
      {kind === 'people' && (
        <>
          <circle cx="48" cy="34" r="12" className="fill-[var(--k-accent)] text-[var(--k-accent)]" />
          <circle cx="74" cy="38" r="10" className="fill-[var(--k-panel)] text-line-strong" />
          <path d="M30 64c2-10 10-16 18-16s16 6 18 16M62 64c2-8 7-12 12-12s10 4 12 12" className="text-line-strong" />
        </>
      )}
      {kind === 'receipt' && (
        <>
          <path d="M40 14h40v52l-6-4-7 4-7-4-7 4-7-4-6 4z" className="fill-[var(--k-panel)] text-line-strong" />
          <path d="M48 28h24M48 38h24M48 48h14" className="text-line-strong" />
          <circle cx="78" cy="56" r="9" className="fill-[var(--k-accent)] text-[var(--k-accent)]" />
        </>
      )}
    </svg>
  )
}

/* ------------------------------------------------------------------ pull to refresh */

/**
 * Pull down at the top of the page to reload (touch screens only). Shows a spinner that follows
 * the finger and spins while the refresh runs.
 */
export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown>; children: ReactNode }) {
  const y = useMotionValue(0)
  const rotate = useTransform(y, [0, 80], [0, 270])
  const opacity = useTransform(y, [10, 60], [0, 1])
  const [busy, setBusy] = useState(false)
  const start = useRef<number | null>(null)
  useEffect(() => {
    const down = (e: TouchEvent) => {
      start.current = window.scrollY <= 0 && !busy ? e.touches[0].clientY : null
    }
    const move = (e: TouchEvent) => {
      if (start.current === null) return
      const d = e.touches[0].clientY - start.current
      y.set(d > 0 ? Math.min(100, d * 0.5) : 0)
    }
    const up = async () => {
      if (start.current === null) return
      start.current = null
      if (y.get() >= 70) {
        haptic()
        setBusy(true)
        y.set(56)
        try {
          await onRefresh()
        } finally {
          setBusy(false)
          y.set(0)
        }
      } else y.set(0)
    }
    window.addEventListener('touchstart', down, { passive: true })
    window.addEventListener('touchmove', move, { passive: true })
    window.addEventListener('touchend', up)
    return () => {
      window.removeEventListener('touchstart', down)
      window.removeEventListener('touchmove', move)
      window.removeEventListener('touchend', up)
    }
  }, [busy, onRefresh, y])
  return (
    <div className="relative">
      <motion.div style={{ height: y, opacity }} className="flex items-end justify-center overflow-hidden lg:hidden" aria-hidden={!busy}>
        <motion.span style={{ rotate }} className={cx('mb-2 grid size-9 place-items-center rounded-full bg-panel shadow-[var(--k-shadow)]', busy && 'animate-spin')}>
          <RefreshCw className="size-4" />
        </motion.span>
      </motion.div>
      {children}
    </div>
  )
}
