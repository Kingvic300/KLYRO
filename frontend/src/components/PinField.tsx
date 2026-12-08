import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { cx } from './ui'

/** Numeric PIN input with a dot row that fills as you type. */
export function PinField({
  label,
  value,
  onChange,
  autoFocus,
  hint,
  digits = 4,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  autoFocus?: boolean
  hint?: string
  /** How many digits the PIN has: the dots and the length follow it. */
  digits?: number
}) {
  const [show, setShow] = useState(false)
  return (
    <label className="block">
      <span className="micro mb-1.5 block">{label}</span>
      <span className="relative flex items-center rounded-xl border border-line-strong bg-ink transition-[border-color,box-shadow] focus-within:border-acid-ink focus-within:shadow-[0_0_0_4px_color-mix(in_oklab,var(--k-accent)_25%,transparent)]">
        <input
          type={show ? 'text' : 'password'}
          inputMode="numeric"
          autoComplete="off"
          autoFocus={autoFocus}
          maxLength={digits}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, digits))}
          className={cx('peer h-12 w-full bg-transparent px-4 font-mono text-lg tracking-[0.4em] text-fg focus:outline-none', !show && 'text-transparent caret-fg selection:bg-transparent selection:text-transparent')}
        />
        {!show && (
          <span className="pointer-events-none absolute left-4 flex gap-2" aria-hidden>
            {Array.from({ length: Math.max(digits, value.length) }).map((_, i) => (
              <span key={i} className={cx('size-2.5 rounded-full transition-colors', i < value.length ? 'bg-fg' : 'bg-line-strong')} />
            ))}
          </span>
        )}
        <button type="button" onClick={() => setShow(!show)} className="absolute right-3 text-faint hover:text-fg" aria-label={show ? 'Hide PIN' : 'Show PIN'}>
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </span>
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
    </label>
  )
}
