/** The app's shared building blocks: Panel, Button, Field, PageHead, Segmented, skeletons, theme and motion. Use these before writing new ones. */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { AnimatePresence, animate, motion, useMotionValue, useTransform, type Variants } from 'motion/react'
import { Check, Copy, Info, Moon, Sun } from 'lucide-react'
import { toast } from './Toast'
import { haptic } from '../lib/haptic'
import { KlyroEmpty } from './KlyroEmpty'
import { Spin } from './Spin'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

export const ease = [0.2, 0.7, 0.2, 1] as const

/** Children inherit these from a parent with initial="hidden" animate="show". */
export const rise: Variants = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease } },
}
export const stagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.02 } },
}

export function Panel({ className, children, label, aside }: { className?: string; children: ReactNode; label?: string; aside?: ReactNode }) {
  return (
    <section className={cx('card overflow-hidden', className)}>
      {(label || aside) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
          <span className="font-display text-[15px] font-semibold">{label}</span>
          {aside}
        </header>
      )}
      {children}
    </section>
  )
}

/** A placeholder shaped like the content that is loading. Pulses unless the user asked for reduced motion. */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cx('block animate-pulse rounded-lg bg-raise motion-reduce:animate-none', className)} />
}

/** A few lines of text-shaped skeletons, for a section whose data is on its way. */
export function SkeletonLines({ lines = 3, className }: { lines?: number; className?: string }) {
  const widths = ['w-3/4', 'w-full', 'w-5/6', 'w-2/3', 'w-1/2']
  return (
    <div role="status" aria-label="Loading" className={cx('space-y-2.5', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cx('h-4', widths[i % widths.length])} />
      ))}
    </div>
  )
}

/** The big amount of a swap. A long number gets smaller, so no digit is ever cut off. */
export function BigAmount({ value, ...props }: InputHTMLAttributes<HTMLInputElement> & { value: string }) {
  return (
    <span className="@container min-w-0 flex-1">
      <input
        data-amount
        inputMode="decimal"
        value={value}
        {...props}
        style={{ fontSize: `clamp(1rem, ${(150 / Math.max(1, value.length)).toFixed(1)}cqw, 3.75rem)` }}
        className="h-15 w-full min-w-0 bg-transparent font-display leading-none font-semibold tracking-tight focus:outline-none"
      />
    </span>
  )
}

/** A card-shaped skeleton: a header line and a few rows, for a whole panel that is loading. */
export function SkeletonPanel({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cx('card space-y-4 p-5', className)}>
      <Skeleton className="h-5 w-40" />
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  )
}

type Variant = 'primary' | 'ghost' | 'danger' | 'quiet'
/**
 * `why`: the reason it can't go ahead yet, in words. The button then stays tappable (looking
 * muted) and says why when tapped, rather than sitting greyed out with no explanation.
 *
 * When `onClick` returns a promise the button shows the ring until it settles, and further taps do
 * nothing. The ring waits a moment, so quick work doesn't flash. `busy` is for work the button can't
 * see, such as a form's submit. A label that brings its own ring (Busy) keeps it: only one shows.
 */
const RING_AFTER = 150

export function Button({
  variant = 'ghost',
  className,
  children,
  why,
  busy,
  onClick,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; why?: string | false | null; busy?: boolean }) {
  const blocked = !!why && !rest.disabled
  const running = useRef(false)
  const [working, setWorking] = useState(false)
  const [ring, setRing] = useState(false)
  const active = working || !!busy
  useEffect(() => {
    if (!active) return
    const t = setTimeout(() => setRing(true), RING_AFTER)
    return () => {
      clearTimeout(t)
      setRing(false)
    }
  }, [active])
  return (
    <button
      {...rest}
      aria-disabled={blocked || active || undefined}
      aria-busy={active || undefined}
      onClick={(e) => {
        if (running.current || busy) {
          e.preventDefault()
          return
        }
        if (blocked) {
          e.preventDefault()
          toast.info(why as string)
          return
        }
        // A light buzz on the main action, on phones that allow it.
        if (variant === 'primary') haptic()
        const work: unknown = onClick?.(e)
        if (!(work instanceof Promise)) return
        running.current = true
        setWorking(true)
        void work.finally(() => {
          running.current = false
          setWorking(false)
        })
      }}
      className={cx(
        blocked && 'opacity-60',
        'k-btn inline-flex h-10 items-center justify-center gap-2 rounded-full px-5 text-sm font-medium transition-[background-color,border-color,color,transform] duration-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100',
        variant === 'primary' && 'bg-acid text-on-acid hover:bg-acid-hi',
        variant === 'ghost' && 'border border-line-strong bg-panel text-fg hover:border-line-strong hover:text-acid-ink',
        variant === 'danger' && 'border border-bad/40 text-bad hover:bg-bad hover:text-white',
        variant === 'quiet' && 'text-dim hover:text-fg',
        className,
      )}
    >
      {ring && <Spin className="k-ring size-4 shrink-0" />}
      {children}
    </button>
  )
}

export function Field({
  label,
  hint,
  suffix,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; suffix?: ReactNode }) {
  return (
    <label className={cx('block', className)}>
      <span className="micro mb-1.5 block">{label}</span>
      <span className="flex items-center rounded-xl border border-line-strong bg-ink transition-[border-color,box-shadow] focus-within:border-acid-ink focus-within:shadow-[0_0_0_4px_color-mix(in_oklab,var(--k-accent)_15%,transparent)]">
        <input
          {...rest}
          className="h-11 w-full min-w-0 bg-transparent px-3.5 text-[14px] text-fg placeholder:text-faint focus:outline-none"
        />
        {suffix && <span className="shrink-0 pr-3.5 font-mono text-xs text-dim">{suffix}</span>}
      </span>
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
    </label>
  )
}

export function CopyText({ value, display, className }: { value: string; display?: string; className?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(value).then(
          () => toast.success('Copied to clipboard'),
          () => toast.error('Could not copy', 'Your browser blocked clipboard access.'),
        )
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
      className={cx('group inline-flex min-w-0 items-center gap-2 font-mono text-[13px] text-fg hover:text-acid-ink', className)}
      title="Copy"
    >
      <span className="truncate">{display ?? value}</span>
      <motion.span key={String(done)} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="shrink-0">
        {done ? <Check className="size-3.5 text-mint" /> : <Copy className="size-3.5 text-faint group-hover:text-acid-ink" />}
      </motion.span>
    </button>
  )
}

export function Dot({ tone = 'acid' }: { tone?: 'acid' | 'warn' | 'bad' | 'dim' }) {
  return (
    <span
      className={cx(
        'inline-block size-2 rounded-full',
        tone === 'acid' && 'bg-mint',
        tone === 'warn' && 'bg-warn',
        tone === 'bad' && 'bg-bad',
        tone === 'dim' && 'bg-faint',
      )}
    />
  )
}

/** A page's title. The explanation sits behind a small (i), so content starts near the top. */
export function PageHead({ title, children, actions, actionsClass }: { code?: string; title: string; children?: ReactNode; actions?: ReactNode; actionsClass?: string }) {
  const key = `klyro.about.${title}`
  const [open, setOpen] = useState(() => !!children && localStorage.getItem(key) === '1')
  const toggle = () => {
    localStorage.setItem(key, open ? '0' : '1')
    setOpen(!open)
  }
  return (
    <motion.div variants={rise} className="mb-5 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-start sm:justify-between">
      <div className="max-w-2xl">
        <div className="flex items-center gap-2">
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-[28px]">{title}</h1>
          {children && (
            <button onClick={toggle} aria-expanded={open} aria-label={open ? `Hide what ${title} is` : `What is ${title}?`} className={cx('grid size-7 place-items-center rounded-full transition-colors', open ? 'bg-raise text-fg' : 'text-faint hover:bg-raise hover:text-fg')}>
              <Info className="size-4" />
            </button>
          )}
        </div>
        <AnimatePresence initial={false}>
          {children && open && (
            <motion.p initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden text-sm leading-relaxed text-dim">
              <span className="block pt-1.5">{children}</span>
            </motion.p>
          )}
        </AnimatePresence>
      </div>
      {actions && <div className={cx('flex shrink-0 flex-wrap gap-2', actionsClass)}>{actions}</div>}
    </motion.div>
  )
}

/** Nothing to show: the Klyro face with the page's icon on it, what it means, and the one thing to do next. */
export function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <KlyroEmpty title={title} badge={icon} action={action}>
      {children}
    </KlyroEmpty>
  )
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string; /** A token or network logo to show before the label. */ icon?: ReactNode }[]
  onChange: (v: T) => void
}) {
  const id = useId()
  return (
    // One row, never wrapped: on phones it spans the width and the options share it equally.
    <div className="flex w-full rounded-full bg-raise p-1 sm:inline-flex sm:w-auto">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          onClick={() => onChange(o.value)}
          className={cx('relative h-8 min-w-0 flex-1 rounded-full px-2 text-xs font-medium whitespace-nowrap transition-colors sm:flex-none sm:px-3.5', o.value === value ? 'text-on-acid' : 'text-dim hover:text-fg')}
        >
          {o.value === value && <motion.span layoutId={id} className="absolute inset-0 rounded-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          <span className="relative inline-flex items-center justify-center gap-1.5">{o.icon}{o.label}</span>
        </button>
      ))}
    </div>
  )
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={cx('relative flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors', on ? 'bg-acid' : 'bg-line-strong')}
    >
      <motion.span layout transition={{ type: 'spring', stiffness: 600, damping: 34 }} className={cx('size-5 rounded-full bg-white shadow', on && 'ml-auto')} />
    </button>
  )
}

const isDark = () => document.documentElement.dataset.theme === 'dark'
/** Every toggle on the page follows the <html data-theme> attribute, so they never disagree. */
function watchTheme(cb: () => void) {
  const o = new MutationObserver(cb)
  o.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => o.disconnect()
}

export function applyTheme(next: boolean) {
  const root = document.documentElement
  if (next) root.dataset.theme = 'dark'
  else delete root.dataset.theme
  localStorage.setItem('klyro.theme', next ? 'dark' : 'light')
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next ? '#121110' : '#f4f2ee')
}

/**
 * Switches light and dark. The new theme grows as a circle from where you clicked (or the
 * middle of the screen) and washes over the whole page. Browsers without view transitions,
 * and people who ask for reduced motion, get a short colour fade instead.
 */
export function useTheme() {
  const dark = useSyncExternalStore(watchTheme, isDark, () => false)
  function toggle(from?: { clientX: number; clientY: number }) {
    const next = !isDark()
    const root = document.documentElement
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const vt = (document as Document & { startViewTransition?: (f: () => void) => { ready: Promise<void>; finished: Promise<void> } }).startViewTransition
    if (!vt || still) {
      root.classList.add('theme-swap')
      applyTheme(next)
      setTimeout(() => root.classList.remove('theme-swap'), 400)
      return
    }
    const x = from?.clientX || innerWidth / 2
    const y = from?.clientY || innerHeight / 2
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    root.classList.add('theme-vt')
    const t = vt.call(document, () => applyTheme(next))
    const done = () => root.classList.remove('theme-vt')
    t.finished.then(done, done)
    t.ready.then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 650, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', pseudoElement: '::view-transition-new(root)' },
      )
    }, () => {})
  }
  return { dark, toggle }
}

/** Light and dark switch: shows the mode it switches to (a moon in light mode, a sun in dark). */
export function ThemeToggle({ className }: { className?: string }) {
  const { dark, toggle } = useTheme()
  const Icon = dark ? Sun : Moon
  return (
    <button
      type="button"
      onClick={(e) => toggle(e)}
      className={cx('grid size-9 shrink-0 place-items-center overflow-hidden rounded-full text-dim transition-colors hover:bg-raise hover:text-fg active:scale-95', className)}
      aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={dark ? 'Light mode' : 'Dark mode'}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={dark ? 'sun' : 'moon'} initial={{ rotate: -90, opacity: 0, scale: 0.6 }} animate={{ rotate: 0, opacity: 1, scale: 1 }} exit={{ rotate: 90, opacity: 0, scale: 0.6 }} transition={{ duration: 0.2, ease }} className="grid place-items-center">
          <Icon className="size-[18px]" strokeWidth={1.8} />
        </motion.span>
      </AnimatePresence>
    </button>
  )
}

/** Counts from the previous value to the new one. */
export function AnimatedNumber({ value, format }: { value: number; format: (n: number) => string }) {
  const mv = useMotionValue(0)
  const text = useTransform(mv, (n) => format(n))
  useEffect(() => {
    const c = animate(mv, value, { duration: 1.1, ease })
    return () => c.stop()
  }, [value, mv])
  return <motion.span>{text}</motion.span>
}

export function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export function until(t: number) {
  const s = Math.max(0, Math.round((t - Date.now()) / 1000))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  return `${m}m ${s % 60}s`
}
