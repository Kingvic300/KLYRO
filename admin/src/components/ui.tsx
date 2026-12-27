/** Shared building blocks for the admin console: buttons, inputs, cards, pills, stats and loading states. */
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check, Copy } from 'lucide-react'
import type { Tone } from '../lib/format'
import { onRefresh } from '../lib/refresh'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/** primary: the one thing to do here. ghost: everything else. danger: takes something away. stop: the last step of that, in a dialog. */
type Variant = 'primary' | 'ghost' | 'danger' | 'stop' | 'quiet'
export function Button({ variant = 'ghost', className, busy, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || busy}
      className={cx(
        'inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full px-4.5 text-sm font-semibold whitespace-nowrap transition-[background-color,color,transform] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        variant === 'primary' && 'bg-acid text-on-acid hover:bg-acid-hi',
        variant === 'ghost' && 'bg-raise text-fg hover:bg-line-strong',
        variant === 'danger' && 'bg-bad/10 text-bad hover:bg-bad hover:text-panel',
        variant === 'stop' && 'bg-bad text-panel hover:opacity-90',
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
      <input {...rest} className="h-11 w-full min-w-0 rounded-xl bg-panel px-3.5 text-sm text-fg ring-1 ring-inset ring-line-strong placeholder:text-faint focus:ring-2 focus:ring-acid focus:outline-none" />
      {hint && <span className="mt-1 block text-xs text-dim">{hint}</span>}
    </label>
  )
}

export function Select({ value, onChange, options, className, label }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string; label?: string }) {
  return (
    <label className={cx('block min-w-0', className)}>
      {label && <span className="micro mb-1.5 block">{label}</span>}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-10 w-full min-w-0 rounded-xl bg-panel px-3 text-sm text-fg ring-1 ring-inset ring-line-strong focus:ring-2 focus:ring-acid focus:outline-none">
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
  ok: 'text-mint',
  warn: 'text-warn',
  bad: 'text-bad',
  info: 'text-acid-ink',
  dim: 'text-dim',
}
/** A status: a coloured dot and the word, on a quiet chip. Colour is never the only signal. */
export function Pill({ tone = 'dim', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cx('inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-current/10 px-2.5 text-xs font-semibold whitespace-nowrap', TONES[tone])}>
      <span className="block truncate first-letter:uppercase">{children}</span>
    </span>
  )
}

/** A number that matters, with its label above and an optional line below. */
export function Stat({ label, value, sub, tone, to }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'bad' | 'warn'; to?: string }) {
  const body = (
    <>
      <p className="text-sm text-dim">{label}</p>
      <p className={cx('mt-1.5 font-display text-2xl leading-none font-semibold tracking-tight [overflow-wrap:anywhere] num sm:text-3xl', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn')}>{value}</p>
      {sub && <p className="mt-2 text-xs text-dim">{sub}</p>}
    </>
  )
  return to ? (
    <Link to={to} className="card block p-4 transition-colors hover:bg-raise/40 sm:p-5">
      {body}
    </Link>
  ) : (
    <div className="card p-4 sm:p-5">{body}</div>
  )
}

export function Card({ title, aside, children, className }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('card min-w-0 overflow-hidden', className)}>
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-2 px-5 pt-5 pb-3">
          <h2 className="font-display text-lg leading-tight font-semibold tracking-[-0.02em]">{title}</h2>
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
    <div className="px-6 py-14 text-center text-sm text-dim">
      <img src="/favicon.svg" alt="" className="mx-auto mb-4 size-10 opacity-25 grayscale" />
      <p className="mx-auto max-w-sm text-balance">{text}</p>
      {children}
    </div>
  )
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="m-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bad/8 px-4 py-3 text-sm text-bad ring-1 ring-bad/25">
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
      <div className={cx('max-w-md rounded-xl px-4 py-3 text-sm font-medium shadow-[var(--k-shadow-3)] [overflow-wrap:anywhere]', t.kind === 'ok' ? 'bg-fg text-ink' : 'bg-bad text-white')}>{t.text}</div>
    </div>
  )
}

/**
 * Loads on mount and when deps change; `reload` loads again, and so does the Refresh button in the top bar. `fn` is told
 * when someone asked for fresh figures. A refresh that fails leaves what is on screen in place.
 */
export function useLoad<T>(fn: (fresh: boolean) => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [n, setN] = useState(0)
  const latest = useRef(fn)
  latest.current = fn
  useEffect(() => {
    // Only the newest request may answer, so a slow earlier one never overwrites it.
    let turn = 0
    let loaded = false
    const load = async (fresh: boolean) => {
      const mine = ++turn
      try {
        const d = await latest.current(fresh)
        if (mine === turn) {
          loaded = true
          setData(d)
          setError(null)
        }
        return true
      } catch (e) {
        if (mine === turn && !loaded) setError((e as Error).message)
        return mine !== turn
      }
    }
    setError(null)
    void load(false)
    const off = onRefresh(() => load(true))
    return () => {
      turn = -1
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n])
  return { data, error, reload: () => setN((x) => x + 1), setData }
}
