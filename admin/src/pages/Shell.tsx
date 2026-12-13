import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeftRight, Code2, CornerDownLeft, Gauge, Inbox, LogOut, Menu, Moon, PanelLeft, Search, Server, ShieldCheck, Sun, Users, Wallet, X } from 'lucide-react'
import { api, setSession, type Row } from '../lib/api'
import { useAdmin } from '../lib/context'
import { STELLAR_ADDR } from '../lib/format'
import { cx, Sk } from '../components/ui'

/** One row per job. The pages inside a section are tabs at the top of the page, so the menu stays short. */
const NAV: { label: string; tone: string; icon: typeof Users; tabs: { label: string; to: string }[] }[] = [
  { label: 'Overview', tone: 'text-acid', icon: Gauge, tabs: [{ label: 'Today', to: '/' }, { label: 'Analytics', to: '/analytics' }] },
  { label: 'Inbox', tone: 'text-pink', icon: Inbox, tabs: [{ label: 'Waiting', to: '/inbox' }, { label: 'Support', to: '/r/support' }, { label: 'Disputes', to: '/r/disputes' }] },
  { label: 'Users', tone: 'text-blue', icon: Users, tabs: [{ label: 'Users', to: '/r/users' }, { label: 'Merchants', to: '/r/merchants' }] },
  {
    label: 'Transactions', tone: 'text-teal',
    icon: ArrowLeftRight,
    tabs: [
      { label: 'All', to: '/transactions' },
      { label: 'Deposits', to: '/transactions/deposits' },
      { label: 'Cross-chain', to: '/transactions/cross-chain' },
      { label: 'Bills', to: '/transactions/bills' },
    ],
  },
  { label: 'Treasury', tone: 'text-mint', icon: Wallet, tabs: [{ label: 'Treasury', to: '/treasury' }] },
  { label: 'Developers', tone: 'text-violet', icon: Code2, tabs: [{ label: 'Developers', to: '/developers' }] },
  { label: 'Server logs', tone: 'text-bad', icon: Server, tabs: [{ label: 'Logs', to: '/system' }, { label: 'Errors', to: '/errors' }] },
  { label: 'Team', tone: 'text-amber', icon: ShieldCheck, tabs: [{ label: 'Staff and roles', to: '/staff' }, { label: 'Audit log', to: '/r/audit' }] },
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
  const { pathname: here } = useLocation()
  const [menu, setMenu] = useState(false)
  const [jump, setJump] = useState(false)
  const [dark, setDark] = useTheme()
  const waiting = useWaiting()
  const loc = useLocation()
  useEffect(() => setMenu(false), [loc.pathname])

  const has = useMemo(() => new Set(resources.map((r) => r.key)), [resources])
  const nav = NAV.map((g) => ({ ...g, tabs: g.tabs.filter((i) => !i.to.startsWith('/r/') || has.has(i.to.slice(3))) })).filter((g) => g.tabs.length)
  const at = here.startsWith('/users/') ? '/r/users' : here
  const section = nav.find((g) => g.tabs.some((t) => t.to === at))
  const items: Item[] = NAV.flatMap((g) => g.tabs.map((i) => ({ to: i.to, label: i.label, group: g.label })))
  const [narrow, setNarrow] = useState(() => localStorage.getItem('klyro.admin.slim') === '1')
  const slim = narrow && !menu
  const fold = () => (localStorage.setItem('klyro.admin.slim', narrow ? '0' : '1'), setNarrow(!narrow))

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

  // Who is signed in, the theme and signing out: one menu in the top bar.
  const account = (
    <details className="relative">
      <summary aria-label="Your account" className="grid size-9 cursor-pointer list-none place-items-center rounded-full bg-gradient-to-br from-acid to-pink text-[13px] font-bold text-white">
        {(email?.[0] ?? '?').toUpperCase()}
      </summary>
      <div className="absolute right-0 z-40 mt-2 w-64 rounded-xl border border-line bg-panel p-1.5 text-[13px] text-fg shadow-[var(--k-shadow-3)]">
        <div className="border-b border-line px-3 py-2">
          <p className="truncate font-semibold" title={email}>
            {email}
          </p>
          <p className="text-xs text-dim capitalize">{role}</p>
        </div>
        <button onClick={() => setDark(!dark)} className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left hover:bg-raise">
          {dark ? <Sun className="size-4 text-amber" /> : <Moon className="size-4 text-violet" />}
          {dark ? 'Light theme' : 'Dark theme'}
        </button>
        <button onClick={signOut} className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-bad hover:bg-bad/10">
          <LogOut className="size-4" />
          Sign out
        </button>
      </div>
    </details>
  )

  const rail = (
    <div className="flex h-full flex-col bg-rail text-rail-fg">
      <div className="flex items-center gap-3 border-b border-rail-line px-4 py-5">
        <img src="/favicon.svg" alt="" className={cx('shrink-0', slim ? 'size-9' : 'size-12')} />
        <div className={cx('min-w-0 leading-tight', slim && 'hidden')}>
          <p className="font-display text-[20px] font-semibold">Klyro Admin</p>
          {network && (
            <p className="mt-0.5 flex items-center gap-1.5 text-[13px] text-rail-dim">
              <span className={cx('size-1.5 rounded-full', network === 'mainnet' ? 'bg-mint' : 'bg-warn')} />
              Stellar {network}
            </p>
          )}
        </div>
      </div>

      <nav aria-label="Admin" className="mt-4 min-h-0 flex-1 space-y-1 px-3">
        {nav.map((g) => (
          <NavLink
            key={g.label}
            to={g.tabs[0]!.to}
            title={g.label}
            aria-current={g === section ? 'page' : undefined}
            className={cx(
              'flex h-11 items-center gap-3 rounded-lg px-3 text-[15px] transition-colors',
              g === section ? 'bg-rail-raise font-semibold text-rail-fg shadow-[inset_3px_0_0_var(--k-accent)]' : 'text-rail-dim hover:bg-rail-raise/60 hover:text-rail-fg',
            )}
          >
            <g.icon className={cx('size-5 shrink-0', g.tone)} />
            {!slim && <span className="flex-1 truncate">{g.label}</span>}
            {!slim && g.label === 'Inbox' && !!waiting && <span className="rounded-full bg-acid px-2 text-xs leading-5 font-bold text-on-acid num">{waiting}</span>}
          </NavLink>
        ))}
      </nav>

    </div>
  )

  return (
    <div className={cx('min-h-dvh lg:grid', narrow ? 'lg:grid-cols-[4.5rem_minmax(0,1fr)]' : 'lg:grid-cols-[17rem_minmax(0,1fr)]')}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:shadow-lg">
        Skip to content
      </a>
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
        {account}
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
          <button onClick={fold} aria-label={narrow ? 'Widen the sidebar' : 'Collapse the sidebar'} className="-ml-6 grid size-8 shrink-0 place-items-center rounded-md text-dim hover:bg-raise hover:text-fg">
            <PanelLeft className="size-4" />
          </button>
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1 truncate text-dim">
            {crumb(here, items).map((c, i, all) => (
              <span key={c}>
                {i > 0 && <span className="px-2 text-faint">/</span>}
                <span className={cx(i === all.length - 1 && 'font-semibold text-fg')}>{c}</span>
              </span>
            ))}
          </nav>
          <button onClick={() => setJump(true)} className="flex h-9 w-[min(28rem,40vw)] shrink-0 items-center gap-2 rounded-full border border-line-strong bg-ink px-4 text-dim hover:border-blue/50 hover:text-fg">
            <Search className="size-4 text-blue" />
            <span className="flex-1 text-left">Search users, transactions, apps</span>
            <kbd className="rounded border border-line px-1 font-mono text-[10px]">Ctrl K</kbd>
          </button>
          <div className="flex flex-1 items-center justify-end gap-2">
            <NavLink to="/inbox" aria-label={`Inbox${waiting ? `, ${waiting} waiting` : ''}`} className="relative grid size-9 place-items-center rounded-full text-pink hover:bg-raise">
              <Inbox className="size-4.5" />
              {!!waiting && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-acid" />}
            </NavLink>
            {account}
          </div>
        </header>
        <main id="main" className="px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
          <div>
            {section && section.tabs.length > 1 && !here.startsWith('/users/') && (
              <nav aria-label={section.label} className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
                {section.tabs.map((t) => (
                  <NavLink key={t.to} to={t.to} end className={({ isActive }) => cx('-mb-px border-b-2 px-3 py-2 text-[13px] whitespace-nowrap', isActive ? 'border-acid font-semibold text-fg' : 'border-transparent text-dim hover:text-fg')}>
                    {t.label}
                  </NavLink>
                ))}
              </nav>
            )}
            <Suspense fallback={<Sk className="h-64 w-full rounded-xl" />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>

      {jump && <Jump items={items} onClose={() => setJump(false)} />}
    </div>
  )
}

function crumb(path: string, items: Item[]) {
  if (path.startsWith('/users/')) return ['Users', `${path.slice(7, 13)}…${path.slice(-6)}`]
  const hit = items.find((i) => i.to === path)
  return !hit ? [] : hit.group === hit.label ? [hit.label] : [hit.group, hit.label]
}

type Found = { to: string; label: string; hint: string }
const HINT: Record<string, string> = { support: 'Support', users: 'User', events: 'Transaction', payments: 'Payment request', deposits: 'Deposit', cashout: 'Cash-out', onramp: 'Purchase', disputes: 'Dispute', merchants: 'Merchant', apps: 'App' }
/** A found record: users open their page, the rest open their table filtered to the record. */
function hit(key: string, r: Row): Found {
  const v = (k: string) => String(r[k] ?? '')
  if (key === 'users') return { to: `/users/${v('address')}`, label: v('name') || v('username') || v('address'), hint: HINT[key]! }
  const id = v('tx_hash') || v('op_id') || v('id')
  return { to: `/r/${key}?q=${encodeURIComponent(id)}`, label: v('title') || v('name') || [v('amount') || v('amount_ngn'), v('asset')].filter(Boolean).join(' ') || id, hint: HINT[key] ?? key }
}

/** The jump box: type a page name, or paste a wallet address to open it. */
function Jump({ items, onClose }: { items: Item[]; onClose: () => void }) {
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])
  const t = q.trim()
  const [found, setFound] = useState<Found[]>([])
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      if (t.length < 3) return setFound([])
      api.search(t).then((r) => live && setFound(r.groups.flatMap((g) => g.items.map((row) => hit(g.key, row)))), () => live && setFound([]))
    }, 250)
    return () => ((live = false), clearTimeout(timer))
  }, [t])
  const n = t.toLowerCase()
  const pages = items.filter((x) => !n || x.label.toLowerCase().includes(n) || x.group.toLowerCase().includes(n)).slice(0, t ? 6 : 12)
  const list: Found[] = [
    ...(STELLAR_ADDR.test(t) ? [{ to: `/users/${t}`, label: `Open wallet ${t.slice(0, 6)}…${t.slice(-6)}`, hint: 'Wallet' }] : []),
    ...found,
    ...pages.map((x) => ({ to: x.to, label: x.label, hint: x.group })),
  ]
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
            placeholder="Name, wallet, transaction hash, reference or page"
            aria-label="Jump to"
            className="h-12 flex-1 bg-transparent text-[14px] placeholder:text-faint focus:outline-none"
          />
          <kbd className="rounded border border-line px-1.5 font-mono text-[10px] text-faint">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto p-1.5">
          {list.map((x, k) => (
            <li key={x.to + x.label + k}>
              <button
                onMouseEnter={() => setI(k)}
                onClick={() => go(x.to)}
                className={cx('flex h-10 w-full items-center gap-3 rounded-md px-3 text-left text-[13px]', k === i ? 'bg-raise text-fg' : 'text-dim')}
              >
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
