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
import { faceSeed, useAvatarVariant } from '../lib/avatars'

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
 * Everyone's own Klyro face: the keyhole mark, drawn from their address or username so the same
 * person always gets the same one. Background colours, eye shape, eye colour, where they look,
 * brows and a small topper all come from the seed. A wallet can pick another of its faces in
 * Settings, and everyone then sees that one. Pass children to show something else instead.
 */
export function Avatar({ seed, name, size = 40, className, children, variant }: { seed: string; name: string; size?: number; className?: string; children?: ReactNode; variant?: number }) {
  // A wallet address shows the face its owner picked; `variant` overrides it (the picker's previews).
  const picked = useAvatarVariant(seed || name)
  const h = hash(faceSeed(seed || name, variant ?? picked))
  const hue = h % 360
  const bg = `hsl(${hue} 76% 74%)`
  if (children)
    return (
      <span aria-hidden className={cx('grid shrink-0 place-items-center rounded-full font-display font-semibold text-[#1a1a1f] select-none', className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: bg }}>
        {children}
      </span>
    )
  return (
    <span aria-hidden className={cx('block shrink-0 overflow-hidden rounded-full select-none', className)} style={{ width: size, height: size, background: bg }}>
      <KlyroFace h={h} hue={hue} />
    </span>
  )
}

const EYE_COLOURS = ['#ff5b2e', '#7dd3fc', '#86efac', '#f9a8d4', '#fdba74', '#c4b5fd', '#fde68a', '#5eead4']
const HEAD = '#1a1a1f'

/** The keyhole face itself, in a 40×40 box. Each trait reads different bits of the hash. */
function KlyroFace({ h, hue }: { h: number; hue: number }) {
  const pick = (shift: number, n: number) => (h >>> shift) % n
  const eye = EYE_COLOURS[pick(3, EYE_COLOURS.length)]
  const shape = pick(7, 5) // 0 almond, 1 round, 2 sleepy, 3 happy, 4 wide
  const dx = [-2, -1, 0, 1, 2][pick(11, 5)]
  const dy = [-1, 0, 0, 1][pick(14, 4)]
  const brow = pick(17, 4) // 0 none, 1 flat, 2 raised, 3 angled
  const top = pick(20, 6) // 0 none, 1 tuft, 2 antenna, 3 cap, 4 halo, 5 bow
  const light = `hsl(${hue} 90% 88%)`
  const tilt = (pick(24, 5) - 2) * 3
  const cx = 20
  const cy = 18
  return (
    <svg viewBox="0 0 40 40" className="size-full" aria-hidden>
      <g transform={`rotate(${tilt} 20 26)`}>
        {/* toppers sit behind and above the head */}
        {top === 2 && (
          <>
            <path d="M20 8V3.5" stroke={HEAD} strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="20" cy="3.2" r="1.9" fill={eye} />
          </>
        )}
        {top === 4 && <ellipse cx="20" cy="5.2" rx="7" ry="1.9" fill="none" stroke="#fff6c2" strokeWidth="1.4" opacity="0.95" />}
        {/* head and keyhole body */}
        <circle cx={cx} cy={cy} r="10.5" fill={HEAD} />
        <path d="M15.2 25.6 13 36.5A2.2 2.2 0 0 0 15.2 39h9.6a2.2 2.2 0 0 0 2.2-2.5l-2.2-10.9Z" fill={HEAD} />
        {top === 1 && <path d="M17 8.6c.6-2.4 2-3.6 3-3.8-.3 1.1-.2 2.2.4 3.2.6-1.2 1.6-2 2.8-2.2-.7 1-1 2-.8 3" fill={HEAD} />}
        {top === 3 && (
          <>
            <path d="M10 15.5a10 10 0 0 1 20 0Z" fill={eye} />
            <path d="M28.5 15.5h4.2a1 1 0 0 1 0 2H28" fill={eye} />
          </>
        )}
        {top === 5 && (
          <g fill={eye}>
            <path d="M20 8.4 16.2 6a.9.9 0 0 0-1.3.8v3.3a.9.9 0 0 0 1.3.8Z" />
            <path d="M20 8.4 23.8 6a.9.9 0 0 1 1.3.8v3.3a.9.9 0 0 1-1.3.8Z" />
            <circle cx="20" cy="8.4" r="1.3" />
          </g>
        )}
        {/* brows */}
        {brow === 1 && <path d="M15 12.2h10" stroke={light} strokeWidth="1.4" strokeLinecap="round" />}
        {brow === 2 && <path d="M15 12.6q5-3 10 0" stroke={light} strokeWidth="1.4" strokeLinecap="round" fill="none" />}
        {brow === 3 && <path d="M15 11.6l10 1.4" stroke={light} strokeWidth="1.4" strokeLinecap="round" />}
        {/* the eye */}
        {shape === 3 ? (
          <path d={`M14.6 ${cy + 1.4}q5.4-6.4 10.8 0`} stroke={eye} strokeWidth="2.4" strokeLinecap="round" fill="none" />
        ) : (
          <>
            {shape === 1 ? <circle cx={cx} cy={cy} r="5" fill={eye} /> : <path d={shape === 4 ? `M12.8 ${cy}C16.5 ${cy - 6.2} 23.5 ${cy - 6.2} 27.2 ${cy} 23.5 ${cy + 6.2} 16.5 ${cy + 6.2} 12.8 ${cy}Z` : `M13.6 ${cy}C16.8 ${cy - 4.6} 23.2 ${cy - 4.6} 26.4 ${cy} 23.2 ${cy + 4.6} 16.8 ${cy + 4.6} 13.6 ${cy}Z`} fill={eye} />}
            <circle cx={cx + dx} cy={cy + dy} r={shape === 1 ? 2.5 : 2.3} fill="#111114" />
            <circle cx={cx + dx + 0.9} cy={cy + dy - 0.9} r="0.75" fill="#fff" opacity="0.9" />
            {shape === 2 && <path d={`M12.8 ${cy - 6}h14.4v${5.6}H12.8Z`} fill={HEAD} />}
            {shape === 2 && <path d={`M13.8 ${cy - 0.4}h12.4`} stroke={eye} strokeWidth="1" strokeLinecap="round" opacity="0.6" />}
          </>
        )}
      </g>
    </svg>
  )
}

/* ------------------------------------------------------------------ amount */

const SIZES = {
  sm: { main: 'text-sm', minor: 'text-[0.8em]', sub: 'text-xs' },
  md: { main: 'text-base', minor: 'text-[0.72em]', sub: 'text-xs' },
  lg: { main: 'text-3xl', minor: 'text-[0.55em]', sub: 'text-sm' },
  xl: { main: 'text-5xl sm:text-6xl', minor: 'text-[0.5em]', sub: 'text-sm' },
}

/** Naira inline, in the same shape as Amount: the kobo smaller and lighter. One format for naira everywhere. */
export function Naira({ n, className }: { n: number; className?: string }) {
  const [whole, minor] = ngnParts(n)
  return (
    <span className={cx('tabular-nums', className)}>
      {n < 0 && '−'}₦{whole}
      {minor && <span className="text-[0.78em] font-medium opacity-55">.{minor}</span>}
    </span>
  )
}

/**
 * Money, one way everywhere: naira first with the kobo smaller, figures that line up, a green
 * "+" for money in and nothing for money out, and the token amount as a quiet second line.
 */
export function Amount({ ngn, sub, dir, size = 'md', kobo = true, className, align = 'right', rolling = false }: { ngn: number | null; sub?: string; dir?: 'in' | 'out'; size?: keyof typeof SIZES; kobo?: boolean; className?: string; align?: 'left' | 'right' | 'center'; rolling?: boolean }) {
  const s = SIZES[size]
  const shown = useRolling(ngn, rolling)
  const [whole, minor] = shown === null ? ['—', ''] : ngnParts(shown)
  // A short token amount stands in for a missing naira figure. A long summary line stays underneath, as before.
  const stand = ngn === null && !!sub && sub.length <= 24
  return (
    <span className={cx('inline-flex flex-col leading-tight', align === 'right' ? 'items-end' : align === 'center' ? 'items-center' : 'items-start', className)}>
      <span className={cx('font-display font-semibold tracking-tight tabular-nums', s.main, dir === 'in' && 'text-mint')}>
        {/* No naira price yet: show the token amount we do have, never a bare dash. */}
        {stand ? (
          <>
            {dir === 'in' && !/^[+−-]/.test(sub) && '+'}
            {sub}
          </>
        ) : (
          <>
            {dir === 'in' && '+'}
            {ngn !== null && '₦'}
            {whole}
            {kobo && minor && <span className={cx('font-medium opacity-55', s.minor)}>.{minor}</span>}
          </>
        )}
      </span>
      {sub && !stand && <span className={cx('tabular-nums text-dim', s.sub)}>{sub}</span>}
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
