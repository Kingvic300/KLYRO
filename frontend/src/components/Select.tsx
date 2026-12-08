import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { cx, ease } from './ui'
import { usePopover } from './popover'

export interface SelectOption<T extends string> {
  value: T
  label: string
}

/**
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
  const place = usePopover(trigger, open, withSearchHeight(options.length), 200)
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
        <span className={cx('truncate', current ? 'text-fg' : 'text-faint')}>{current?.label ?? placeholder}</span>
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
            className="flex flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-xl"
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
            <ul ref={list} role="listbox" aria-label={label} className="max-h-64 min-h-0 flex-1 overflow-y-auto p-1">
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
                      'flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm',
                      o.value === value ? 'bg-acid font-medium text-on-acid' : i === hi ? 'bg-raise' : '',
                    )}
                  >
                    <span className="truncate">{o.label}</span>
                    {o.value === value && <Check className="size-3.5 shrink-0" />}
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

const withSearchHeight = (n: number) => Math.min(n, 7) * 36 + (n > 10 ? 52 : 0) + 8
