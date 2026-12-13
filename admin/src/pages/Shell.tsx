import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ChartLine, ChevronRight, CornerDownLeft, Database, Gauge, Inbox, LogOut, Menu, Moon, Search, Server, ShieldCheck, Sun, Users, Wallet, X } from 'lucide-react'
import { api, setSession } from '../lib/api'
import { useAdmin } from '../lib/context'
import { STELLAR_ADDR } from '../lib/format'
import { cx } from '../components/ui'

/**
 * The menu: the sections staff use every day, under plain names. Every other table (usernames,
 * phones, push subscriptions…) is one click away in All data, and a person's own records are on
 * their page, so the menu stays short.
 */
const NAV: { group: string; items: { key: string; label: string; to?: string }[] }[] = [
  { group: 'Customers', items: [{ key: 'merchants', label: 'Merchants' }] },
  {
    group: 'Money',
    items: [
      { key: 'events', label: 'Transactions' },
      { key: 'deposits', label: 'Deposits' },
      { key: 'disputes', label: 'Disputes' },
      { key: 'payments', label: 'Payment requests' },
      { key: 'bridge', label: 'Cross-chain' },
    ],
  },
  {
    group: 'Naira',
    items: [
      { key: 'onramp', label: 'Purchases' },
      { key: 'cashout', label: 'Cash-outs' },
      { key: 'bills', label: 'Bills' },
    ],
  },
  {
    group: 'Developers',
    items: [
      { key: 'dev_accounts', label: 'Developers' },
      { key: 'apps', label: 'Apps' },
      { key: 'webhooks', label: 'Webhooks' },
    ],
  },
  {
    group: 'Settings',
    items: [
      { key: 'staff-page', label: 'Staff', to: '/staff' },
      { key: 'audit', label: 'Audit log' },
      { key: 'system-page', label: 'Server', to: '/system' },
    ],
  },
]

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : ''
    localStorage.setItem('klyro.admin.theme', dark ? 'dark' : 'light')
  }, [dark])
  return [dark, setDark] as const
}

/** How many things wait for a person, for the Inbox badge. Checked every minute. */
function useWaiting() {
  const [n, setN] = useState<number | null>(null)
  const loc = useLocation()
  useEffect(() => {
    let live = true
    const load = () => api.overview().then((o) => live && setN(Object.values(o.attention).reduce((a, b) => a + b, 0)), () => {})
    load()
    const t = setInterval(load, 60_000)
    return () => ((live = false), clearInterval(t))
  }, [loc.pathname])
  return n
}

type Item = { to: string; label: string; group: string }

export default function Shell() {
  const { resources, email, role, network } = useAdmin()
  const here = useLocation().pathname
  const [menu, setMenu] = useState(false)
  const [jump, setJump] = useState(false)
  const [dark, setDark] = useTheme()
  const waiting = useWaiting()
  const loc = useLocation()
  useEffect(() => setMenu(false), [loc.pathname])

  const has = useMemo(() => new Set(resources.map((r) => r.key)), [resources])
  const nav = NAV.map((g) => ({ group: g.group, items: g.items.filter((i) => i.to || has.has(i.key)).map((i) => ({ to: i.to ?? `/r/${i.key}`, label: i.label, group: g.group })) })).filter((g) => g.items.length)
  // The jump box finds every table, not only the ones in the menu.
  const items: Item[] = useMemo(
    () => [
      ...resources.filter((r) => r.key !== 'users').map((r) => ({ to: `/r/${r.key}`, label: r.label, group: r.group })),
      { to: '/staff', label: 'Staff', group: 'Settings' },
      { to: '/system', label: 'Server and database', group: 'Settings' },
      { to: '/data', label: 'All data', group: 'Settings' },
      { to: '/treasury', label: 'Treasury', group: 'Money' },
      { to: '/analytics', label: 'Analytics', group: 'Settings' },
    ],
    [resources],
  )

  // "/" or ⌘K opens the jump box from anywhere but a text field.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const k = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'
      if (!k && (e.key !== '/' || t.closest('input,textarea,select,[contenteditable]'))) return
      e.preventDefault()
      setJump(true)
    }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [])

  const signOut = async () => {
    await api.logout().catch(() => {})
    setSession(null)
  }

  const link = ({ isActive }: { isActive: boolean }) =>
    cx(
      'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors',
      isActive ? 'bg-rail-raise font-semibold text-rail-fg shadow-[inset_2px_0_0_var(--k-accent)]' : 'text-rail-dim hover:bg-rail-raise/60 hover:text-rail-fg',
    )

  const rail = (
    <div className="flex h-full flex-col bg-rail text-rail-fg">
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
        <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
        <div className="min-w-0 leading-tight">
          <p className="font-display text-[14px] font-semibold">Klyro Admin</p>
          {network && (
            <p className="flex items-center gap-1.5 text-[11px] text-rail-dim">
              <span className={cx('size-1.5 rounded-full', network === 'mainnet' ? 'bg-mint' : 'bg-warn')} />
              Stellar {network}
            </p>
          )}
        </div>
      </div>

      <div className="px-3">
        <button
          onClick={() => setJump(true)}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-rail-line bg-rail-raise/50 px-2.5 text-[13px] text-rail-dim hover:text-rail-fg"
        >
          <Search className="size-3.5" />
          <span className="flex-1 text-left">Jump to or find a wallet</span>
          <kbd className="rounded border border-rail-line px-1 font-mono text-[10px]">/</kbd>
        </button>
      </div>

      <nav aria-label="Admin" className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <div className="space-y-px">
          <NavLink to="/inbox" className={link}>
            <Inbox className="size-4" />
            <span className="flex-1">Inbox</span>
            {!!waiting && <span className="rounded-full bg-acid px-1.5 text-[11px] leading-[18px] font-bold text-on-acid num">{waiting}</span>}
          </NavLink>
          <NavLink to="/" end className={link}>
            <Gauge className="size-4" /> Overview
          </NavLink>
          <NavLink to="/analytics" className={link}>
            <ChartLine className="size-4" /> Analytics
          </NavLink>
          <NavLink to="/treasury" className={link}>
            <Wallet className="size-4" /> Treasury
          </NavLink>
          <NavLink to="/r/users" className={({ isActive }) => link({ isActive: isActive || loc.pathname.startsWith('/users/') })}>
            <Users className="size-4" /> Users
          </NavLink>
        </div>

        {nav.map(({ group: g, items: list }) => {
          return (
            <div key={g} className="mt-5">
              <p className="mb-1 px-2.5 text-[11px] font-semibold text-rail-dim/70">{g}</p>
              <div className="space-y-px">
                {list.map((i) => (
                  <NavLink key={i.to} to={i.to} className={link}>
                    <span className="truncate">{i.label}</span>
                  </NavLink>
                ))}
              </div>
            </div>
          )
        })}
        <div className="mt-5 border-t border-rail-line pt-3">
          <NavLink to="/data" className={link}>
            <Database className="size-4" /> All data
          </NavLink>
        </div>
      </nav>

      <div className="border-t border-rail-line p-3">
        <div className="flex items-center gap-2.5 rounded-md px-1.5 py-1">
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-rail-raise text-[12px] font-semibold">{(email?.[0] ?? '?').toUpperCase()}</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-rail-dim" title={email}>
            {email}
          </span>
          <button onClick={() => setDark(!dark)} aria-label={dark ? 'Light theme' : 'Dark theme'} title={dark ? 'Light theme' : 'Dark theme'} className="grid size-7 place-items-center rounded-md text-rail-dim hover:bg-rail-raise hover:text-rail-fg">
            {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
          </button>
          <button onClick={signOut} aria-label="Sign out" title="Sign out" className="grid size-7 place-items-center rounded-md text-rail-dim hover:bg-rail-raise hover:text-bad">
            <LogOut className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  )

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh lg:block">{rail}</aside>

      {/* Phones and tablets: a slim bar, and the rail as a drawer. */}
      <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-line bg-panel/90 px-3 backdrop-blur lg:hidden">
        <button onClick={() => setMenu(true)} aria-label="Open menu" className="grid size-9 place-items-center rounded-md text-dim hover:bg-raise hover:text-fg">
          <Menu className="size-5" />
        </button>
        <img src="/favicon.svg" alt="" className="size-6" />
        <span className="font-display text-[14px] font-semibold">Klyro Admin</span>
        <button onClick={() => setJump(true)} aria-label="Jump to" className="ml-auto grid size-9 place-items-center rounded-md text-dim hover:bg-raise hover:text-fg">
          <Search className="size-4.5" />
        </button>
        <NavLink to="/inbox" aria-label={`Inbox${waiting ? `, ${waiting} waiting` : ''}`} className="relative grid size-9 place-items-center rounded-md text-dim hover:bg-raise hover:text-fg">
          <Inbox className="size-4.5" />
          {!!waiting && <span className="absolute top-1 right-1 size-2 rounded-full bg-acid" />}
        </NavLink>
      </header>
      {menu && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMenu(false)} />
          <div role="dialog" aria-modal aria-label="Menu" className="absolute inset-y-0 left-0 w-[min(17rem,85vw)] shadow-[var(--k-shadow-3)]">
            <button onClick={() => setMenu(false)} aria-label="Close menu" className="absolute top-3.5 right-3 z-10 grid size-8 place-items-center rounded-md text-rail-dim hover:bg-rail-raise hover:text-rail-fg">
              <X className="size-4" />
            </button>
            {rail}
          </div>
        </div>
      )}

      <div className="min-w-0">
        <header className="sticky top-0 z-30 hidden h-12 items-center gap-3 border-b border-line bg-panel/90 px-10 text-[13px] backdrop-blur lg:flex">
          <nav aria-label="Breadcrumb" className="min-w-0 truncate text-dim">
            {crumb(here, items).map((c, i, all) => (
              <span key={c}>
                {i > 0 && <span className="px-2 text-faint">/</span>}
                <span className={cx(i === all.length - 1 && 'font-semibold text-fg')}>{c}</span>
              </span>
            ))}
          </nav>
          <button onClick={() => setJump(true)} className="ml-auto flex h-8 w-64 items-center gap-2 rounded-md border border-line bg-ink px-2.5 text-dim hover:text-fg">
            <Search className="size-3.5" />
            <span className="flex-1 text-left">Search</span>
            <kbd className="rounded border border-line px-1 font-mono text-[10px]">Ctrl K</kbd>
          </button>
          <NavLink to="/inbox" aria-label={`Inbox${waiting ? `, ${waiting} waiting` : ''}`} className="relative grid size-8 place-items-center rounded-md text-dim hover:bg-raise hover:text-fg">
            <Inbox className="size-4" />
            {!!waiting && <span className="absolute top-1 right-1 size-2 rounded-full bg-acid" />}
          </NavLink>
          <span className="rounded-md border border-line px-2 py-0.5 text-xs text-dim">{role}</span>
        </header>
        <main className="px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
          <div className="mx-auto max-w-[90rem]">
            <Outlet />
          </div>
        </main>
      </div>

      {jump && <Jump items={items} onClose={() => setJump(false)} />}
    </div>
  )
}

function crumb(path: string, items: Item[]) {
  if (path === '/') return ['Overview']
  if (path === '/inbox') return ['Inbox']
  if (path === '/analytics') return ['Analytics']
  if (path === '/r/users') return ['Users']
  if (path.startsWith('/users/')) return ['Users', `${path.slice(7, 13)}…${path.slice(-6)}`]
  const hit = items.find((i) => i.to === path)
  return hit ? [hit.group, hit.label] : []
}

/** The jump box: type a page name, or paste a wallet address to open it. */
function Jump({ items, onClose }: { items: Item[]; onClose: () => void }) {
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])
  const t = q.trim()
  const all: { to: string; label: string; hint: string; icon: ReactNode }[] = [
    ...(STELLAR_ADDR.test(t) ? [{ to: `/users/${t}`, label: `Open wallet ${t.slice(0, 6)}…${t.slice(-6)}`, hint: 'Wallet', icon: <Wallet className="size-4" /> }] : []),
    { to: '/inbox', label: 'Inbox', hint: 'Needs a person', icon: <Inbox className="size-4" /> },
    { to: '/', label: 'Overview', hint: 'Money and usage', icon: <Gauge className="size-4" /> },
    { to: '/r/users', label: 'Users', hint: 'People', icon: <Users className="size-4" /> },
    ...items.map((x) => ({ to: x.to, label: x.label, hint: x.group, icon: x.group === 'Settings' ? (x.to === '/staff' ? <ShieldCheck className="size-4" /> : <Server className="size-4" />) : <ChevronRight className="size-4" /> })),
  ]
  const n = t.toLowerCase()
  const list = STELLAR_ADDR.test(t) ? all.slice(0, 1) : all.filter((x) => !n || x.label.toLowerCase().includes(n) || x.hint.toLowerCase().includes(n)).slice(0, 12)
  useEffect(() => setI(0), [q])
  const go = (to: string) => (nav(to), onClose())
  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal aria-label="Jump to">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-xl border border-line bg-panel shadow-[var(--k-shadow-3)]">
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="size-4 text-faint" />
          <input
            ref={ref}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') return onClose()
              if (e.key === 'Enter' && list[i]) return go(list[i].to)
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              e.preventDefault()
              setI((x) => (e.key === 'ArrowDown' ? Math.min(x + 1, list.length - 1) : Math.max(x - 1, 0)))
            }}
            placeholder="Page name, or paste a wallet address"
            aria-label="Jump to"
            className="h-12 flex-1 bg-transparent text-[14px] placeholder:text-faint focus:outline-none"
          />
          <kbd className="rounded border border-line px-1.5 font-mono text-[10px] text-faint">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto p-1.5">
          {list.map((x, k) => (
            <li key={x.to}>
              <button
                onMouseEnter={() => setI(k)}
                onClick={() => go(x.to)}
                className={cx('flex h-10 w-full items-center gap-3 rounded-md px-3 text-left text-[13px]', k === i ? 'bg-raise text-fg' : 'text-dim')}
              >
                <span className="text-faint">{x.icon}</span>
                <span className="flex-1 truncate font-medium">{x.label}</span>
                <span className="text-xs text-faint">{x.hint}</span>
                {k === i && <CornerDownLeft className="size-3.5 text-faint" />}
              </button>
            </li>
          ))}
          {!list.length && <li className="px-3 py-6 text-center text-sm text-dim">Nothing matches “{t}”.</li>}
        </ul>
      </div>
    </div>
  )
}

/** A page's title row: where you are above the title, what the page is for below it, actions on the right. */
export function PageHead({ title, sub, crumb, children }: { title: ReactNode; sub?: ReactNode; crumb?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        {crumb && <div className="mb-1.5 text-[12px] text-dim">{crumb}</div>}
        <h1 className="font-display text-[22px] font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {sub && <p className="mt-1 max-w-2xl text-[13px] text-dim">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}
