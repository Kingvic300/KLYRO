/**
 * Home, made yours, all kept on this device: the four shortcuts and the layout (full or simple), pinned
 * tokens, pages you used lately, a greeting with today's rate, "last updated", dark mode by the time of
 * day, and a "what's new" sheet from the changelog.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, Banknote, ChevronRight, Clock, History, LineChart, Plus, QrCode, Receipt, Settings2, Sparkles, Split, Users, type LucideIcon, ChartPie } from 'lucide-react'
import { SendIcon } from './NavIcons'
import { Modal } from './Modal'
import { Button, Segmented, applyTheme, cx } from './ui'
import { allItems } from '../pages/app/nav'
import { CHANGELOG } from '../lib/changelog'
import { useNgnRate } from '../lib/worth'
import { naira } from '../lib/rateAlerts'

export const SHORTCUTS: Record<string, { label: string; icon: LucideIcon | typeof SendIcon }> = {
  '/app/pay': { label: 'Send', icon: SendIcon },
  '/app/receive': { label: 'Receive', icon: Plus },
  '/app/buy': { label: 'Buy', icon: Banknote },
  '/app/payday': { label: 'Payday', icon: ChartPie },
  '/app/bills': { label: 'Bills', icon: Receipt },
  '/app/cash-out': { label: 'Cash out', icon: ArrowUpFromLine },
  '/app/swap': { label: 'Swap', icon: ArrowLeftRight },
  '/app/requests': { label: 'Request', icon: QrCode },
  '/app/split': { label: 'Split', icon: Split },
  '/app/rates': { label: 'Rates', icon: LineChart },
  '/app/history': { label: 'History', icon: History },
  '/app/contacts': { label: 'People', icon: Users },
  '/app/add': { label: 'Add money', icon: ArrowDownToLine },
}

export interface HomePrefs {
  shortcuts: string[]
  layout: 'full' | 'simple'
  pinned: string[]
  /** The balance card: always dark, or following the app's light or dark theme. */
  card?: 'dark' | 'theme'
  /** Hidden prompts, by name, so they don't come back every visit. */
  dismissed?: string[]
}
const KEY = 'klyro.home'
const DEFAULTS: HomePrefs = { shortcuts: ['/app/pay', '/app/receive', '/app/buy', '/app/bills'], layout: 'full', pinned: [] }
let prefs: HomePrefs = (() => {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
})()
const subs = new Set<() => void>()
export function setHomePrefs(patch: Partial<HomePrefs>) {
  prefs = { ...prefs, ...patch }
  localStorage.setItem(KEY, JSON.stringify(prefs))
  subs.forEach((f) => f())
}
export const useHomePrefs = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => prefs,
  )

/** Pick the four Home shortcuts and how much Home shows. */
/** `compact`: a round icon button, for beside History in the balance card. */
export function CustomizeHome({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const p = useHomePrefs()
  const [picked, setPicked] = useState<string[]>(p.shortcuts)
  return (
    <>
      {compact ? (
        <button onClick={() => (setPicked(p.shortcuts), setOpen(true))} title="Customise Home" className="inline-flex h-10 items-center gap-1.5 rounded-full border border-line bg-raise/60 px-3.5 text-sm font-medium text-dim transition-colors hover:text-fg">
          <Settings2 className="size-4" /> <span className="hidden sm:inline">Edit</span>
          <span className="sr-only sm:hidden">Customise Home</span>
        </button>
      ) : (
        <button onClick={() => (setPicked(p.shortcuts), setOpen(true))} className="inline-flex items-center gap-1 text-xs font-medium text-dim hover:text-fg">
          <Settings2 className="size-3.5" /> Customise Home
        </button>
      )}
      {open && (
        <Modal title="Customise Home" onClose={() => setOpen(false)}>
          <div className="space-y-5 px-6 pt-2 pb-5">
            <div>
              <p className="micro mb-2 text-dim">Layout</p>
              <Segmented
                value={p.layout}
                onChange={(v) => setHomePrefs({ layout: v })}
                options={[
                  { value: 'full', label: 'Everything' },
                  { value: 'simple', label: 'Simple' },
                ]}
              />
              <p className="mt-1.5 text-xs text-dim">Simple keeps your balance, shortcuts and recent payments, and hides the rest.</p>
            </div>
            <div>
              <p className="micro mb-2 text-dim">Balance card</p>
              <Segmented
                value={p.card ?? 'dark'}
                onChange={(v) => setHomePrefs({ card: v })}
                options={[
                  { value: 'dark', label: 'Always dark' },
                  { value: 'theme', label: 'Match the app' },
                ]}
              />
            </div>
            <div>
              <p className="micro mb-2 text-dim">Shortcuts: pick four ({picked.length} of 4)</p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {Object.entries(SHORTCUTS).map(([to, s]) => {
                  const on = picked.includes(to)
                  return (
                    <button
                      key={to}
                      aria-pressed={on}
                      onClick={() => setPicked(on ? picked.filter((x) => x !== to) : picked.length < 4 ? [...picked, to] : picked)}
                      className={cx('flex flex-col items-center gap-1.5 rounded-2xl border py-3 text-xs font-medium', on ? 'border-fg bg-raise' : 'border-line text-dim hover:border-line-strong')}
                    >
                      <s.icon className="size-4" />
                      {s.label}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="primary" className="flex-1" disabled={picked.length !== 4} onClick={() => (setHomePrefs({ shortcuts: picked }), setOpen(false))}>
                Save
              </Button>
              <Button onClick={() => (setHomePrefs(DEFAULTS), setOpen(false))}>Reset</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}

/** "Good evening, Ada. $1 is ₦1,546 today." */
export function Greeting({ name }: { name?: string }) {
  const rate = useNgnRate()
  const h = new Date().getHours()
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
  return (
    <p className="text-sm text-dim">
      {part}
      {name ? `, ${name.split(/\s+/)[0]}` : ''}.{rate ? ` $1 is ${naira(rate)} today.` : ''}
    </p>
  )
}

/** When the balance was last read, refreshed each minute so "2 min ago" stays true. */
export function LastUpdated({ at }: { at: number | null }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [])
  if (!at) return null
  const m = Math.floor((Date.now() - at) / 60_000)
  return (
    <p className="flex items-center gap-1 text-xs text-faint">
      <Clock className="size-3" /> Updated {m < 1 ? 'just now' : `${m} min ago`}. Pull down to refresh.
    </p>
  )
}

/* ---------------------------------------------------------------- recently used */

const RECENT = 'klyro.recentPages'
const skip = new Set(['/app'])
/** Remembers wallet pages as they are opened (the last six, newest first). */
export function useTrackRecent() {
  const { pathname } = useLocation()
  useEffect(() => {
    const item = allItems.find((n) => n.to === pathname) ?? (SHORTCUTS[pathname] ? { to: pathname } : null)
    if (!item || skip.has(item.to)) return
    let list: string[] = []
    try {
      list = JSON.parse(localStorage.getItem(RECENT) ?? '[]')
    } catch {
      /* start fresh */
    }
    localStorage.setItem(RECENT, JSON.stringify([item.to, ...list.filter((x) => x !== item.to)].slice(0, 6)))
  }, [pathname])
}
export function RecentlyUsed() {
  let list: string[] = []
  try {
    list = JSON.parse(localStorage.getItem(RECENT) ?? '[]')
  } catch {
    list = []
  }
  const items = list.map((to) => ({ to, label: allItems.find((n) => n.to === to)?.label ?? SHORTCUTS[to]?.label })).filter((x) => x.label)
  if (items.length < 2) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-dim">Recently used</span>
      {items.map((x) => (
        <Link key={x.to} to={x.to} className="rounded-full border border-line px-2.5 py-1 text-xs font-medium text-dim hover:border-line-strong hover:text-fg">
          {x.label}
        </Link>
      ))}
    </div>
  )
}

/* ---------------------------------------------------------------- dark mode by the time of day */

const AUTO = 'klyro.themeAuto'
export const themeByTime = () => localStorage.getItem(AUTO) === '1'
export const setThemeByTime = (on: boolean) => (localStorage.setItem(AUTO, on ? '1' : '0'), on && applyByTime())
const applyByTime = () => {
  const h = new Date().getHours()
  const dark = h < 7 || h >= 19
  if ((document.documentElement.dataset.theme === 'dark') !== dark) applyTheme(dark)
}
/** When on, dark from 7 pm to 7 am and light in the day, checked every ten minutes. */
export function useThemeByTime() {
  useEffect(() => {
    if (!themeByTime()) return
    applyByTime()
    const t = setInterval(() => themeByTime() && applyByTime(), 600_000)
    return () => clearInterval(t)
  }, [])
}

/* ---------------------------------------------------------------- what's new */

const SEEN = 'klyro.seenChangelog'
/** Once per changelog date: the newest app changes, in a sheet. A first visit just records the date. */
export function WhatsNew() {
  const latest = CHANGELOG.find((e) => e.items.some((i) => i.area === 'app'))
  const [open, setOpen] = useState(() => {
    if (!latest) return false
    const seen = localStorage.getItem(SEEN)
    if (!seen) {
      localStorage.setItem(SEEN, latest.date)
      return false
    }
    return seen < latest.date
  })
  if (!open || !latest) return null
  const close = () => (localStorage.setItem(SEEN, latest.date), setOpen(false))
  const mine = latest.items.filter((i) => i.area === 'app')
  const picked = mine.filter((i) => i.brief).slice(0, 3)
  // A day with nothing picked out still says what changed, by title.
  const [lead, ...rest] = (picked.length ? picked : mine.slice(0, 3)).map((i) => ({ title: i.title, line: i.brief?.line, to: i.brief?.to ?? '/changelog' }))
  const Lead = iconFor(lead!.to)
  const more = mine.length - 1 - rest.length
  return (
    <Modal title="What's new" onClose={close}>
      <div className="px-4 pt-2 pb-4 sm:px-6 sm:pb-6">
        <Link to={lead!.to} onClick={close} className="theme-dark block rounded-3xl bg-panel p-5 text-fg transition-transform active:scale-[0.99]">
          <span className="grid size-11 place-items-center rounded-2xl bg-acid text-on-acid">
            <Lead className="size-5" />
          </span>
          <span className="mt-4 block font-display text-2xl font-semibold tracking-tight">{lead!.title}</span>
          {lead!.line && <span className="mt-1 block text-sm text-dim">{lead!.line}</span>}
          <span className="mt-4 inline-flex items-center gap-1 text-sm font-semibold">
            Open <ChevronRight className="size-4" />
          </span>
        </Link>
        {rest.length > 0 && (
          <div className="mt-2">
            {rest.map((i) => {
              const Icon = iconFor(i.to)
              return (
                <Link key={i.title} to={i.to} onClick={close} className="flex items-center gap-3 rounded-2xl px-2 py-3 transition-colors hover:bg-raise/60">
                  <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-raise">
                    <Icon className="size-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{i.title}</span>
                    {i.line && <span className="block text-sm text-dim">{i.line}</span>}
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-faint" />
                </Link>
              )
            })}
          </div>
        )}
        <Button variant="primary" className="mt-3 h-12 w-full text-base" onClick={close}>
          Got it
        </Button>
        <Link to="/changelog" onClick={close} className="mt-1 flex h-10 items-center justify-center text-sm font-medium text-dim hover:text-fg">
          {more > 0 ? `See all ${mine.length} changes` : 'All changes'}
        </Link>
      </div>
    </Modal>
  )
}

const iconFor = (to: string) => allItems.find((n) => n.to === to)?.icon ?? Sparkles
