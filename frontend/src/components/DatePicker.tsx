import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { cx, ease } from './ui'
import { usePopover } from './popover'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

const pad = (n: number) => String(n).padStart(2, '0')
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`
const parse = (s?: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '')
  return m ? { y: +m[1], m: +m[2] - 1, d: +m[3] } : null
}
const daysIn = (y: number, m: number) => new Date(y, m + 1, 0).getDate()
/** "12 March 1998" */
export const formatDate = (s: string) => {
  const p = parse(s)
  return p ? `${p.d} ${MONTHS[p.m]} ${p.y}` : ''
}

/** A list that opens under its button: used for the month and the year. */
function Menu<T extends number>({ value, options, label, onPick }: { value: T; options: { v: T; l: string; off?: boolean }[]; label: string; onPick: (v: T) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (!open) return
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'center' })
    const out = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('pointerdown', out)
    return () => document.removeEventListener('pointerdown', out)
  }, [open])
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-sm font-medium hover:bg-raise"
      >
        {options.find((o) => o.v === value)?.l}
        <ChevronDown className={cx('size-3.5 text-dim transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <ul ref={list} role="listbox" aria-label={label} className="absolute top-9 left-0 z-20 max-h-56 min-w-full overflow-y-auto rounded-xl border border-line bg-panel p-1 shadow-lg">
          {options.map((o) => (
            <li key={o.v}>
              <button
                type="button"
                role="option"
                aria-selected={o.v === value}
                disabled={o.off}
                onClick={() => (onPick(o.v), setOpen(false))}
                className={cx(
                  'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm whitespace-nowrap',
                  o.v === value ? 'bg-acid text-on-acid font-medium' : 'hover:bg-raise',
                  o.off && 'pointer-events-none opacity-35',
                )}
              >
                {o.l}
                {o.v === value && <Check className="size-3.5" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * A date field with its own calendar. `value` and `onChange` use YYYY-MM-DD, like <input type="date">;
 * the field shows "12 March 1998". `min`/`max` (YYYY-MM-DD) bound what can be picked, and the calendar
 * opens on `max`'s month when nothing is chosen yet (for a birth date: the youngest allowed age).
 */
export function DatePicker({
  label,
  value,
  onChange,
  min = '1900-01-01',
  max,
  placeholder = 'Choose a date',
  hint,
  className,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  min?: string
  max?: string
  placeholder?: string
  hint?: ReactNode
  className?: string
}) {
  const today = new Date()
  const lo = parse(min)!
  const hi = parse(max) ?? { y: today.getFullYear(), m: today.getMonth(), d: today.getDate() }
  const picked = parse(value)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => (picked ? { y: picked.y, m: picked.m } : { y: hi.y, m: hi.m }))
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const place = usePopover(trigger, open, 340, 300)

  useEffect(() => {
    if (!open) return
    if (picked) setView({ y: picked.y, m: picked.m })
    const out = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', out)
    document.addEventListener('keydown', esc)
    return () => (document.removeEventListener('pointerdown', out), document.removeEventListener('keydown', esc))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const key = (y: number, m: number, d = 1) => iso(y, m, d)
  const before = (a: string, b: string) => a < b
  const offDay = (d: number) => before(key(view.y, view.m, d), min) || (!!max && before(max, key(view.y, view.m, d)))
  const canPrev = !before(key(view.y, view.m, 1), key(lo.y, lo.m, 1)) && key(view.y, view.m) !== key(lo.y, lo.m)
  const canNext = key(view.y, view.m) !== key(hi.y, hi.m) && before(key(view.y, view.m), key(hi.y, hi.m))
  const step = (n: number) => setView(({ y, m }) => ({ y: y + Math.floor((m + n) / 12), m: (((m + n) % 12) + 12) % 12 }))
  // Keep the month in range when the year changes.
  const setYear = (y: number) => {
    let m = view.m
    if (y === hi.y && m > hi.m) m = hi.m
    if (y === lo.y && m < lo.m) m = lo.m
    setView({ y, m })
  }

  const lead = (new Date(view.y, view.m, 1).getDay() + 6) % 7 // Monday first
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: daysIn(view.y, view.m) }, (_, i) => i + 1)]
  const years = Array.from({ length: hi.y - lo.y + 1 }, (_, i) => hi.y - i)
  const isToday = (d: number) => view.y === today.getFullYear() && view.m === today.getMonth() && d === today.getDate()

  return (
    <div ref={box} className={cx('relative block', className)}>
      <span className="micro mb-1.5 block">{label}</span>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'flex h-11 w-full items-center justify-between rounded-xl border bg-ink px-3.5 text-left text-[14px] transition-[border-color,box-shadow]',
          open ? 'border-acid-ink shadow-[0_0_0_4px_color-mix(in_oklab,var(--k-accent)_15%,transparent)]' : 'border-line-strong',
        )}
      >
        <span className={picked ? 'text-fg' : 'text-faint'}>{picked ? formatDate(value) : placeholder}</span>
        <CalendarDays className="size-4 text-dim" />
      </button>
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
      {createPortal(
      <AnimatePresence>
        {open && (
          <motion.div
            ref={pop}
            style={{ ...place, width: 300, maxWidth: 'calc(100vw - 1rem)', maxHeight: undefined }}
            role="dialog"
            aria-label={label}
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.16, ease }}
            className="rounded-2xl border border-line bg-panel p-3 shadow-xl"
          >
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center">
                <Menu label="Month" value={view.m} onPick={(m) => setView((v) => ({ ...v, m }))} options={MONTHS.map((l, i) => ({ v: i, l, off: before(key(view.y, i), key(lo.y, lo.m)) || before(key(hi.y, hi.m), key(view.y, i)) }))} />
                <Menu label="Year" value={view.y} onPick={setYear} options={years.map((y) => ({ v: y, l: String(y) }))} />
              </div>
              <div className="flex">
                <button type="button" aria-label="Previous month" disabled={!canPrev} onClick={() => step(-1)} className="grid size-8 place-items-center rounded-lg hover:bg-raise disabled:opacity-30">
                  <ChevronLeft className="size-4" />
                </button>
                <button type="button" aria-label="Next month" disabled={!canNext} onClick={() => step(1)} className="grid size-8 place-items-center rounded-lg hover:bg-raise disabled:opacity-30">
                  <ChevronRight className="size-4" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {DAYS.map((d) => (
                <span key={d} className="py-1 text-[11px] font-medium text-faint">
                  {d}
                </span>
              ))}
              {cells.map((d, i) =>
                d === null ? (
                  <span key={`e${i}`} />
                ) : (
                  <button
                    key={d}
                    type="button"
                    disabled={offDay(d)}
                    onClick={() => (onChange(iso(view.y, view.m, d)), setOpen(false))}
                    className={cx(
                      'grid aspect-square place-items-center rounded-lg text-sm tabular-nums transition-colors',
                      picked && picked.y === view.y && picked.m === view.m && picked.d === d ? 'bg-acid font-semibold text-on-acid' : 'hover:bg-raise',
                      isToday(d) && 'ring-1 ring-line-strong',
                      'disabled:pointer-events-none disabled:opacity-30',
                    )}
                  >
                    {d}
                  </button>
                ),
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>,
      document.body,
      )}
    </div>
  )
}
