import { useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { Check, Copy, X } from 'lucide-react'
import type { Tone } from '../lib/format'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

type Variant = 'primary' | 'ghost' | 'danger' | 'quiet'
export function Button({ variant = 'ghost', className, busy, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || busy}
      className={cx(
        'inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        variant === 'primary' && 'bg-acid text-on-acid hover:bg-acid-hi',
        variant === 'ghost' && 'border border-line-strong bg-panel text-fg hover:border-fg',
        variant === 'danger' && 'border border-bad/40 text-bad hover:bg-bad hover:text-white',
        variant === 'quiet' && 'text-dim hover:bg-raise hover:text-fg',
        className,
      )}
    >
      {busy && <Spinner className="size-4" />}
      {children}
    </button>
  )
}

export function Input({ label, hint, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label?: string; hint?: ReactNode }) {
  return (
    <label className={cx('block min-w-0', className)}>
      {label && <span className="micro mb-1.5 block">{label}</span>}
      <input {...rest} className="h-10 w-full min-w-0 rounded-xl border border-line-strong bg-ink px-3 text-sm text-fg placeholder:text-faint focus:border-acid-ink focus:outline-none" />
      {hint && <span className="mt-1 block text-xs text-dim">{hint}</span>}
    </label>
  )
}

export function Select({ value, onChange, options, className, label }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string; label?: string }) {
  return (
    <label className={cx('block min-w-0', className)}>
      {label && <span className="micro mb-1.5 block">{label}</span>}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-10 w-full min-w-0 rounded-xl border border-line-strong bg-ink px-3 text-sm text-fg focus:border-acid-ink focus:outline-none">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

const TONES: Record<Tone, string> = {
  ok: 'bg-mint/12 text-mint',
  warn: 'bg-warn/12 text-warn',
  bad: 'bg-bad/12 text-bad',
  info: 'bg-acid/20 text-acid-ink',
  dim: 'bg-raise text-dim',
}
export function Pill({ tone = 'dim', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cx('inline-flex max-w-full items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONES[tone])}>{children}</span>
}

export function Card({ title, aside, children, className }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('card min-w-0 overflow-hidden', className)}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="font-display text-[15px] font-semibold">{title}</h2>
          {aside}
        </header>
      )}
      {children}
    </section>
  )
}

/** Ring spinner: a faint full track with a turning arc in the current text colour. */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={cx('shrink-0 animate-spin [animation-duration:700ms]', className)}>
      <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeOpacity="0.18" strokeWidth="2.5" />
      <path d="M21.5 12A9.5 9.5 0 0 0 12 2.5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  )
}

export function Loading({ text = 'Loading…', full }: { text?: string; full?: boolean }) {
  return (
    <div role="status" className={cx('flex flex-col items-center justify-center gap-3 text-sm text-dim', full ? 'min-h-dvh' : 'min-h-48 p-10')}>
      <Spinner className="size-7 text-acid-ink" />
      <span>{text}</span>
    </div>
  )
}

/** One grey placeholder bar with a soft shimmer. Size it with classes. */
export function Sk({ className }: { className?: string }) {
  return <span aria-hidden className={cx('sk block rounded-md', className)} />
}
const W = ['w-3/4', 'w-1/2', 'w-2/3', 'w-5/6', 'w-2/5']

/** Table placeholder: a header row and `rows` lines; phones get stacked cards. */
export function SkTable({ cols = 5, rows = 8 }: { cols?: number; rows?: number }) {
  return (
    <div role="status" aria-label="Loading">
      <div className="hidden md:block">
        <div className="grid gap-4 border-b border-line px-5 py-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))` }}>
          {Array.from({ length: cols }, (_, c) => <Sk key={c} className="h-2.5 w-16" />)}
        </div>
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="grid gap-4 border-b border-line px-5 py-3.5 last:border-0" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))` }}>
            {Array.from({ length: cols }, (_, c) => <Sk key={c} className={cx('h-3.5', W[(r + c) % W.length])} />)}
          </div>
        ))}
      </div>
      <div className="divide-y divide-line md:hidden">
        {Array.from({ length: Math.min(rows, 5) }, (_, r) => (
          <div key={r} className="space-y-2.5 px-4 py-4">
            {Array.from({ length: 4 }, (_, c) => (
              <div key={c} className="flex justify-between gap-6">
                <Sk className="h-3 w-16" />
                <Sk className={cx('h-3', c % 2 ? 'w-20' : 'w-28')} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

/** List placeholder: rows with an avatar, two text lines and a trailing pill. */
export function SkList({ rows = 4, avatar = true }: { rows?: number; avatar?: boolean }) {
  return (
    <ul role="status" aria-label="Loading" className="divide-y divide-line">
      {Array.from({ length: rows }, (_, r) => (
        <li key={r} className="flex items-center gap-3 px-5 py-3.5">
          {avatar && <Sk className="size-9 shrink-0 rounded-full" />}
          <div className="min-w-0 flex-1 space-y-2">
            <Sk className={cx('h-3.5', W[r % W.length])} />
            <Sk className="h-2.5 w-1/3" />
          </div>
          <Sk className="h-6 w-16 rounded-full" />
        </li>
      ))}
    </ul>
  )
}

/** Label/value rows, as in a details card. */
export function SkRows({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="divide-y divide-line">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex items-center justify-between gap-6 px-5 py-3.5">
          <Sk className="h-3 w-24" />
          <Sk className={cx('h-3', r % 2 ? 'w-20' : 'w-32')} />
        </div>
      ))}
    </div>
  )
}

/** A card with a title bar and `body` inside. */
export function SkCard({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <div className={cx('card overflow-hidden', className)}>
      <div className="border-b border-line px-5 py-4">
        <Sk className="h-4 w-32" />
      </div>
      {children ?? <SkRows />}
    </div>
  )
}

/** Small chart cards. */
export function SkCharts({ n = 6 }: { n?: number }) {
  return (
    <div role="status" aria-label="Loading" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="card p-5">
          <Sk className="h-3 w-24" />
          <Sk className="mt-2 h-6 w-16" />
          <div className="mt-5 flex h-24 items-end gap-1">
            {Array.from({ length: 18 }, (_, b) => (
              <span key={b} className="sk flex-1 rounded-sm" style={{ height: `${25 + ((b * 37 + i * 13) % 70)}%` }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

export function Empty({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="p-10 text-center text-sm text-dim">
      <p>{text}</p>
      {children}
    </div>
  )
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="m-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bad/10 px-4 py-3 text-sm text-bad">
      <span className="min-w-0 [overflow-wrap:anywhere]">{error}</span>
      {onRetry && (
        <Button variant="ghost" className="h-8" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}

export function CopyText({ value, display, className }: { value: string; display?: ReactNode; className?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      title={value}
      onClick={(e) => {
        e.stopPropagation()
        navigator.clipboard.writeText(value).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1200)
        })
      }}
      className={cx('inline-flex max-w-full min-w-0 items-center gap-1.5 text-left hover:text-acid-ink', className)}
    >
      <span className="min-w-0 truncate">{display ?? value}</span>
      {done ? <Check className="size-3 shrink-0 text-mint" /> : <Copy className="size-3 shrink-0 opacity-50" />}
    </button>
  )
}

/** A panel from the right on desktop, a sheet from the bottom on phones. Esc and the backdrop close it. */
export function Drawer({ title, sub, onClose, children, footer }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', k)
      document.body.style.overflow = prev
    }
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end sm:items-stretch">
      <div className="absolute inset-0 bg-ink/60 backdrop-blur-sm" onClick={onClose} />
      <div role="dialog" aria-modal aria-label={typeof title === 'string' ? title : 'Details'} className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-line bg-panel shadow-2xl sm:max-h-none sm:max-w-xl sm:rounded-none sm:rounded-l-3xl">
        <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-lg font-semibold [overflow-wrap:anywhere]">{title}</h2>
            {sub && <div className="mt-0.5 text-sm text-dim">{sub}</div>}
          </div>
          <button onClick={onClose} aria-label="Close" className="grid size-9 shrink-0 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg">
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">{children}</div>
        {footer && <footer className="shrink-0 border-t border-line px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</footer>}
      </div>
    </div>
  )
}

/** Tiny toast: one message at a time, bottom centre. */
type ToastMsg = { kind: 'ok' | 'bad'; text: string; id: number }
let push: (t: ToastMsg) => void = () => {}
export const toast = {
  ok: (text: string) => push({ kind: 'ok', text, id: Date.now() }),
  bad: (text: string) => push({ kind: 'bad', text, id: Date.now() }),
}
export function Toaster() {
  const [t, setT] = useState<ToastMsg | null>(null)
  useEffect(() => {
    push = setT
  }, [])
  useEffect(() => {
    if (!t) return
    const h = setTimeout(() => setT(null), t.kind === 'bad' ? 6000 : 3000)
    return () => clearTimeout(h)
  }, [t])
  if (!t) return null
  return (
    <div role="status" className="fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4">
      <div className={cx('max-w-md rounded-2xl px-4 py-3 text-sm shadow-xl [overflow-wrap:anywhere]', t.kind === 'ok' ? 'bg-fg text-ink' : 'bg-bad text-white')}>{t.text}</div>
    </div>
  )
}

/** Loads on mount and when deps change; `reload` loads again. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    setError(null)
    fn().then(
      (d) => live && setData(d),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n])
  return { data, error, reload: () => setN((x) => x + 1), setData }
}
