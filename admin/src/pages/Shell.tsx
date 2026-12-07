import { useEffect, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Banknote, ChevronRight, Code2, Search, Gauge, LogOut, Menu, Moon, Server, Sun, Users, Wallet, X, Boxes, ShieldCheck } from 'lucide-react'
import { api, setSession } from '../lib/api'
import { useAdmin } from '../lib/context'
import { cx } from '../components/ui'

const GROUP_ICON: Record<string, typeof Users> = { People: Users, Money: Wallet, Naira: Banknote, Developers: Code2, System: Server, Solana: Boxes }

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : ''
    localStorage.setItem('klyro.admin.theme', dark ? 'dark' : 'light')
  }, [dark])
  return [dark, setDark] as const
}

export default function Shell() {
  const { resources, email, network } = useAdmin()
  const [menu, setMenu] = useState(false)
  const [dark, setDark] = useTheme()
  const loc = useLocation()
  useEffect(() => setMenu(false), [loc.pathname])
  const groups = [...new Set(resources.map((r) => r.group))]
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  // Groups start folded; the one holding the current page is always open.
  const [opened, setOpened] = useState<string[]>(() => JSON.parse(localStorage.getItem('klyro.admin.opened') ?? '[]'))
  const toggle = (g: string) =>
    setOpened((c) => {
      const next = c.includes(g) ? c.filter((x) => x !== g) : [...c, g]
      localStorage.setItem('klyro.admin.opened', JSON.stringify(next))
      return next
    })
  useEffect(() => setQuery(''), [loc.pathname])
  // "/" focuses the filter from anywhere except a text field.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key !== '/' || t.closest('input,textarea,select,[contenteditable]')) return
      e.preventDefault()
      if (window.matchMedia('(min-width: 1024px)').matches) searchRef.current?.focus()
      else setMenu(true)
    }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [])
  const signOut = async () => {
    await api.logout().catch(() => {})
    setSession(null)
  }
  const row = ({ isActive }: { isActive: boolean }) =>
    cx(
      'relative flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors',
      isActive
        ? 'bg-raise font-medium text-fg before:absolute before:inset-y-1.5 before:-left-[10px] before:w-[3px] before:rounded-r-full before:bg-acid'
        : 'text-dim hover:bg-raise/60 hover:text-fg',
    )

  // Links per group, filtered by the search box.
  const needle = query.trim().toLowerCase()
  const items = (g: string) => {
    const list = resources.filter((r) => r.group === g).map((r) => ({ to: `/r/${r.key}`, label: r.label, icon: null as ReactNode }))
    if (g === 'System')
      list.push({ to: '/staff', label: 'Manage staff', icon: <ShieldCheck className="size-3.5" /> }, { to: '/system', label: 'Server and database', icon: <Server className="size-3.5" /> })
    return needle ? list.filter((i) => i.label.toLowerCase().includes(needle)) : list
  }
  const activeGroup = groups.find((g) => items(g).some((i) => loc.pathname === i.to))

  const nav = (
    <nav className="px-3 pb-6" aria-label="Admin">
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), e.currentTarget.blur())}
          placeholder="Jump to…"
          aria-label="Filter pages"
          className="h-8 w-full rounded-lg border border-line bg-ink pr-8 pl-8 text-[13px] text-fg placeholder:text-faint focus:border-acid-ink focus:outline-none"
        />
        <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-line px-1 font-mono text-[10px] text-faint">/</kbd>
      </div>

      {!needle && (
        <NavLink to="/" end className={row}>
          <Gauge className="size-3.5" /> Overview
        </NavLink>
      )}

      <div className="mt-2 space-y-1">
        {groups.map((g) => {
          const list = items(g)
          if (needle && !list.length) return null
          const Icon = GROUP_ICON[g] ?? Server
          const open = !!needle || g === activeGroup || opened.includes(g)
          return (
            <div key={g}>
              <button
                type="button"
                onClick={() => toggle(g)}
                aria-expanded={open}
                className="group flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[11px] font-semibold tracking-[0.06em] text-faint uppercase hover:text-dim"
              >
                <Icon className="size-3.5" />
                <span className="flex-1 text-left">{g}</span>
                <span className="font-mono text-[10px] font-normal tracking-normal opacity-0 group-hover:opacity-100">{list.length}</span>
                <ChevronRight className={cx('size-3.5 transition-transform', open && 'rotate-90')} />
              </button>
              {open && (
                <div className="mb-2 ml-[17px] space-y-px border-l border-line pl-2">
                  {list.map((i) => (
                    <NavLink key={i.to} to={i.to} className={row}>
                      {i.icon} <span className="truncate">{i.label}</span>
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          )
        })}
        {needle && groups.every((g) => !items(g).length) && <p className="px-2.5 py-2 text-[13px] text-faint">Nothing matches “{query.trim()}”.</p>}
      </div>
    </nav>
  )

  const brand = (
    <div className="flex min-w-0 items-center gap-2.5">
      <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
      <div className="min-w-0 leading-tight">
        <p className="font-display text-[15px] font-semibold">Klyro Admin</p>
        {network && (
          <p className="flex items-center gap-1.5 text-[11px] text-dim">
            <span className={cx('size-1.5 rounded-full', network === 'mainnet' ? 'bg-mint' : 'bg-warn')} />
            Stellar {network}
          </p>
        )}
      </div>
    </div>
  )
  const foot = (
    <div className="flex items-center gap-2 border-t border-line p-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-acid font-display text-sm font-semibold text-on-acid uppercase">{email?.[0] ?? '?'}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium" title={email}>
          {email?.split('@')[0]}
        </p>
        <p className="truncate text-[11px] text-faint">{email?.split('@')[1]}</p>
      </div>
      <button onClick={() => setDark(!dark)} title={dark ? 'Light theme' : 'Dark theme'} aria-label={dark ? 'Light theme' : 'Dark theme'} className="grid size-8 place-items-center rounded-lg text-dim hover:bg-raise hover:text-fg">
        {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </button>
      <button onClick={signOut} title="Sign out" aria-label="Sign out" className="grid size-8 place-items-center rounded-lg text-dim hover:bg-raise hover:text-bad">
        <LogOut className="size-4" />
      </button>
    </div>
  )

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_1fr]">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-panel lg:flex">
        <div className="px-5 py-4">{brand}</div>
        <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
        {foot}
      </aside>
      {/* Phone top bar and menu */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-panel/90 px-4 py-3 backdrop-blur lg:hidden">
        {brand}
        <button onClick={() => setMenu(true)} aria-label="Open menu" className="grid size-10 place-items-center rounded-full hover:bg-raise">
          <Menu className="size-5" />
        </button>
      </header>
      {menu && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink/60" onClick={() => setMenu(false)} />
          <div role="dialog" aria-modal aria-label="Menu" className="absolute inset-y-0 left-0 flex w-[min(20rem,85vw)] flex-col bg-panel shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4">
              {brand}
              <button onClick={() => setMenu(false)} aria-label="Close menu" className="grid size-9 place-items-center rounded-full hover:bg-raise">
                <X className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
            {foot}
          </div>
        </div>
      )}
      <main className="min-w-0 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <Outlet />
      </main>
    </div>
  )
}

export function PageHead({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {sub && <p className="mt-1 text-sm text-dim">{sub}</p>}
      </div>
      {children}
    </div>
  )
}
