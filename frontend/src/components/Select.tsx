import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { TokenLogo, hasTokenLogo } from './TokenLogo'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { cx, ease } from './ui'
import { usePopover } from './popover'

/** A round logo that quietly disappears if the file is missing. */
function OptionImage({ src }: { src: string }) {
  const [gone, setGone] = useState(false)
  return gone ? <span className="size-6 shrink-0" /> : <img src={src} alt="" draggable={false} loading="lazy" onError={() => setGone(true)} className="size-6 shrink-0 rounded-full bg-white object-cover" />
}

export interface SelectOption<T extends string> {
  value: T
  label: string
  /** A second line. */
  description?: string
  /** A small image (a bank's logo) shown beside the label in the dropdown. */
  image?: string
  /** A logo beside the label in the dropdown. "USDC on Base" and the like get theirs without asking. */
  icon?: ReactNode
}

/** An option's logo in the dropdown, if it has one. */
function optionLogo(o: SelectOption<string>, all: SelectOption<string>[]): ReactNode {
  if (o.icon) return o.icon
  if (o.image) return <OptionImage src={o.image} />
  const [title, sub] = split(o)
  if (hasTokenLogo(title)) return <TokenLogo symbol={title} network={sub} className="size-7" />
  return all.some((x) => x.image || x.icon) ? <span className="grid size-6 shrink-0 place-items-center rounded-full bg-raise text-[10px] font-bold text-dim">{o.label.trim()[0]?.toUpperCase()}</span> : null
}

/**
 * Short lists (4 options or fewer) show as option cards, all visible and one tap away; longer
 * lists are a dropdown. Pass variant to force one.
 *
 * A dropdown in Klyro's style, used in place of <select>. Long lists (over 10 options) get a search
 * box. Keyboard: arrows move, Enter picks, Esc closes, typing filters.
 */
export function Select<T extends string>({
  label,
  value,
  onChange,
  options,
  placeholder = 'Choose',
  hint,
  searchable,
  className,
  variant,
}: {
  label: string
  value: T | ''
  onChange: (v: T) => void
  options: SelectOption<T>[]
  placeholder?: string
  hint?: ReactNode
  searchable?: boolean
  className?: string
  variant?: 'cards' | 'dropdown'
}) {
  const cards = variant ? variant === 'cards' : options.length > 0 && options.length <= 4 && !searchable
  if (cards) return <OptionCards label={label} value={value} onChange={onChange} options={options} hint={hint} className={className} />
  return <Dropdown label={label} value={value} onChange={onChange} options={options} placeholder={placeholder} hint={hint} searchable={searchable} className={className} />
}

/** "USDC on Stellar" → title "USDC", subtitle "on Stellar", when no description is given. */
const split = (o: { label: string; description?: string }): [string, string | undefined] => {
  if (o.description) return [o.label, o.description]
  const i = o.label.indexOf(' on ')
  return i > 0 ? [o.label.slice(0, i), o.label.slice(i + 1)] : [o.label, undefined]
}

function OptionCards<T extends string>({
  label,
  value,
  onChange,
  options,
  hint,
  className,
}: {
  label: string
  value: T | ''
  onChange: (v: T) => void
  options: SelectOption<T>[]
  hint?: ReactNode
  className?: string
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const at = Math.max(0, options.findIndex((o) => o.value === value))
  const move = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const n = (i + d + options.length) % options.length
    onChange(options[n].value)
    refs.current[n]?.focus()
  }
  return (
    <div className={cx('block', className)}>
      <span className="micro mb-1.5 block">{label}</span>
      <div role="radiogroup" aria-label={label} className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2">
        {options.map((o, i) => {
          const on = o.value === value
          const [title, sub] = split(o)
          return (
            <button
              key={o.value}
              ref={(el) => {
                refs.current[i] = el
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={i === at ? 0 : -1}
              onClick={() => onChange(o.value)}
              onKeyDown={(e) => move(e, i)}
              className={cx(
                'relative flex min-h-14 flex-col justify-center rounded-xl border px-3.5 py-2.5 text-left transition-[border-color,background-color,box-shadow]',
                on
                  ? 'border-acid-ink bg-acid/10 shadow-[0_0_0_3px_color-mix(in_oklab,var(--k-accent)_15%,transparent)]'
                  : 'border-line-strong bg-ink hover:border-fg/30 hover:bg-raise/60',
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5 pr-6">
                {hasTokenLogo(title) && <TokenLogo symbol={title} network={sub} className="size-7" />}
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-fg">{title}</span>
                  {sub && <span className="block truncate text-xs text-dim">{sub}</span>}
                </span>
              </span>
              <span
                className={cx(
                  'absolute top-2.5 right-2.5 grid size-4.5 place-items-center rounded-full border transition-colors',
                  on ? 'border-acid bg-acid text-on-acid' : 'border-line-strong',
                )}
              >
                {on && <Check className="size-3" strokeWidth={3} />}
              </span>
            </button>
          )
        })}
      </div>
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
    </div>
  )
}

function Dropdown<T extends string>({
  label,
  value,
  onChange,
  options,
  placeholder = 'Choose',
  hint,
  searchable,
  className,
}: {
  label: string
  value: T | ''
  onChange: (v: T) => void
  options: SelectOption<T>[]
  placeholder?: string
  hint?: ReactNode
  searchable?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const place = usePopover(trigger, open, withSearchHeight(options.length, options.some((o) => o.description) ? 52 : 44), 200)
  const withSearch = searchable ?? options.length > 10
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? options.filter((o) => o.label.toLowerCase().includes(t)) : options
  }, [q, options])
  const current = options.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    setQ('')
    setHi(Math.max(0, options.findIndex((o) => o.value === value)))
    requestAnimationFrame(() => {
      if (withSearch) search.current?.focus()
      list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'center' })
    })
    const out = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('pointerdown', out)
    return () => document.removeEventListener('pointerdown', out)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  useEffect(() => setHi(0), [q])
  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [hi, open])

  const pick = (o: SelectOption<T>) => {
    onChange(o.value)
    setOpen(false)
    trigger.current?.focus()
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) (e.preventDefault(), setOpen(true))
      return
    }
    if (e.key === 'Escape') (e.preventDefault(), setOpen(false), trigger.current?.focus())
    else if (e.key === 'ArrowDown') (e.preventDefault(), setHi((i) => Math.min(shown.length - 1, i + 1)))
    else if (e.key === 'ArrowUp') (e.preventDefault(), setHi((i) => Math.max(0, i - 1)))
    else if (e.key === 'Enter' && shown[hi]) (e.preventDefault(), pick(shown[hi]))
  }

  return (
    <div ref={box} className={cx('relative block', className)} onKeyDown={onKey}>
      <span className="micro mb-1.5 block">{label}</span>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'flex h-11 w-full items-center justify-between gap-2 rounded-xl border bg-ink px-3.5 text-left text-[14px] transition-[border-color,box-shadow]',
          open ? 'border-acid-ink shadow-[0_0_0_4px_color-mix(in_oklab,var(--k-accent)_15%,transparent)]' : 'border-line-strong',
        )}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {current && optionLogo(current, options)}
          <span className={cx('truncate', current ? 'text-fg' : 'text-faint')}>{current?.label ?? placeholder}</span>
        </span>
        <ChevronDown className={cx('size-4 shrink-0 text-dim transition-transform', open && 'rotate-180')} />
      </button>
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
      {createPortal(
      <AnimatePresence>
        {open && (
          <motion.div
            ref={pop}
            style={place}
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.16, ease }}
            className="glass glass-thick flex flex-col overflow-hidden rounded-2xl"
          >
            {withSearch && (
              <div className="flex items-center gap-2 border-b border-line px-3">
                <Search className="size-4 shrink-0 text-faint" />
                <input
                  ref={search}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={`Search ${label.toLowerCase()}`}
                  aria-label={`Search ${label}`}
                  className="h-11 w-full bg-transparent text-sm text-fg placeholder:text-faint focus:outline-none"
                />
              </div>
            )}
            <ul ref={list} role="listbox" aria-label={label} className="max-h-80 min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-1.5">
              {shown.length === 0 && <li className="px-3 py-2.5 text-sm text-dim">Nothing matches “{q}”.</li>}
              {shown.map((o, i) => (
                <li key={o.value}>
                  <button
                    type="button"
                    role="option"
                    data-i={i}
                    aria-selected={o.value === value}
                    onClick={() => pick(o)}
                    onPointerMove={() => setHi(i)}
                    className={cx(
                      'flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-2.5 py-1.5 text-left text-sm text-fg transition-colors',
                      i === hi ? 'bg-raise' : o.value === value ? 'bg-acid/10' : '',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      {optionLogo(o, options)}
                      <span className="min-w-0">
                        <span className={cx('block truncate', o.value === value && 'font-semibold')}>{o.label}</span>
                        {o.description && <span className="block truncate text-xs text-dim">{o.description}</span>}
                      </span>
                    </span>
                    {o.value === value && (
                      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-acid text-on-acid">
                        <Check className="size-3" strokeWidth={3} />
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>,
      document.body,
      )}
    </div>
  )
}

const withSearchHeight = (n: number, row: number) => Math.min(Math.min(n, 7) * row, 320) + (n > 10 ? 52 : 0) + 12
