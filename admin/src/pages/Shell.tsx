/** The console's frame: navigation, theme, and the page heading every page uses. */
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeftRight, ChartColumn, Code2, CornerDownLeft, Gauge, Inbox, LogOut, Menu, Moon, PanelLeft, RefreshCw, Scale, Search, Server, ShieldCheck, Sun, Users, Wallet, X } from 'lucide-react'
import { api, setSession, type Row } from '../lib/api'
import { useAdmin } from '../lib/context'
import { STELLAR_ADDR } from '../lib/format'
import { NetworkLogo } from '../components/TokenLogo'
import { Boundary } from '../components/Boundary'
import { cx, Sk, toast } from '../components/ui'
import { onRefresh, refreshAll } from '../lib/refresh'
import { can, type Permission } from '../lib/roles'

type Page = { label: string; to: string; needs?: Permission }
type Section = { label: string; group?: string; icon: typeof Users; pages: Page[] }
/** The rail holds one row per kind of work, under a heading where it has a `group`; the pages inside it are tabs at the top. */
const NAV: Section[] = [
  { label: 'Overview', icon: Gauge, pages: [{ label: 'Overview', to: '/' }] },
  { label: 'Inbox', icon: Inbox, pages: [{ label: 'Waiting', to: '/inbox' }, { label: 'Support', to: '/r/support' }, { label: 'Disputes', to: '/r/disputes' }] },
  {
    label: 'Money',
    group: 'Customers',
    icon: ArrowLeftRight,
    pages: [
      { label: 'All transactions', to: '/transactions' },
      { label: 'Deposits', to: '/transactions/deposits' },
      { label: 'Cross-chain', to: '/transactions/cross-chain' },
      { label: 'Bills', to: '/transactions/bills' },
      { label: 'Claim links', to: '/r/links' },
      { label: 'Giveaways', to: '/r/giveaways' },
    ],
  },
  { label: 'People', group: 'Customers', icon: Users, pages: [{ label: 'Users', to: '/r/users' }, { label: 'Recover accounts', to: '/recover' }, { label: 'Merchants', to: '/r/merchants' }] },
  { label: 'Developers', group: 'Customers', icon: Code2, pages: [{ label: 'Developers', to: '/developers' }, { label: 'Wallets from apps', to: '/r/app_wallets' }] },
  { label: 'Treasury', group: 'Business', icon: Wallet, pages: [{ label: 'Treasury', to: '/treasury' }] },
  { label: 'Analytics', group: 'Business', icon: ChartColumn, pages: [{ label: 'Analytics', to: '/analytics' }] },
  { label: 'System', group: 'Operations', icon: Server, pages: [{ label: 'Server logs', to: '/system' }, { label: 'Errors', to: '/errors' }] },
  { label: 'Compliance', group: 'Operations', icon: Scale, pages: [{ label: 'Compliance', to: '/compliance', needs: 'aml' }] },
  { label: 'Team', group: 'Operations', icon: ShieldCheck, pages: [{ label: 'Staff and roles', to: '/staff' }, { label: 'Audit log', to: '/r/audit' }] },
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
    const load = () => api.overview().then((o) => (live && setN(Object.values(o.attention).reduce((a, b) => a + b, 0)), true), () => false)
    void load()
    const t = setInterval(load, 60_000)
    const off = onRefresh(load)
    return () => ((live = false), clearInterval(t), off())
  }, [loc.pathname])
  return n
}

/** Whether each chain Klyro runs on is answering, at the foot of the sidebar. Checked every minute. */
function Networks() {
  const [list, setList] = useState<{ name: string; state: string; detail: string }[]>([])
  useEffect(() => {
    let live = true
    const load = (fresh = false) => api.health(fresh).then((h) => (live && setList(h.checks.filter((c) => /RPC$|Horizon/.test(c.name))), true), () => false)
    void load()
    const t = setInterval(() => void load(), 60_000)
    const off = onRefresh(() => load(true))
    return () => ((live = false), clearInterval(t), off())
  }, [])
  if (!list.length) return null
  const bad = list.filter((c) => c.state !== 'operational')
  return (
    <NavLink to="/system" className="block rounded-lg px-3 py-2.5 hover:bg-rail-raise [@media(max-height:640px)]:hidden">
      <p className="flex items-center gap-2.5 text-[13px] font-medium text-rail-dim">
        <span aria-hidden className={cx('size-2 shrink-0 rounded-full', !bad.length ? 'bg-dot-ok' : bad.some((c) => c.state === 'down') ? 'bg-dot-bad' : 'bg-dot-warn')} />
        {bad.length ? `${bad.length} of ${list.length} networks need a look` : `All ${list.length} networks up`}
      </p>
      {!!bad.length && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {bad.map((c) => {
            const name = c.name.replace(/ RPC$/, '').replace(/^Stellar Horizon$/, 'Horizon')
            return (
              <li key={c.name} title={c.detail} className="flex items-center gap-2 text-[13px] text-rail-fg">
                <NetworkLogo network={name === 'Horizon' ? 'stellar' : name} className="size-4" />
                <span className="flex-1 truncate">{name}</span>
                <span className={c.state === 'down' ? 'text-bad' : 'text-warn'}>{c.state === 'down' ? 'Down' : 'Slow'}</span>
              </li>
            )
          })}
        </ul>
      )}
    </NavLink>
  )
}

/** Loads everything on the page again. It turns while it works, and says so if part of the page could not be loaded. */
function Refresh({ className }: { className: string }) {
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState('')
  const run = async () => {
    if (busy) return
    setBusy(true)
    // Long enough to be seen, however fast the answer.
    const [failed] = await Promise.all([refreshAll(), new Promise((r) => setTimeout(r, 500))])
    setBusy(false)
    if (failed) return toast.bad('Some of this page could not be refreshed. Try again in a moment.')
    setAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
    toast.ok('Up to date.')
  }
  return (
    <button onClick={() => void run()} aria-label="Refresh this page" aria-busy={busy} title={at ? `Refresh. Last done at ${at}` : 'Refresh'} className={cx('grid shrink-0 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg', className)}>
      <RefreshCw className={cx('size-4.5', busy && 'animate-spin')} />
    </button>
  )
}

type Item = { to: string; label: string; group: string; icon: typeof Users }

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
  const nav = NAV.map((g) => ({ ...g, pages: g.pages.filter((p) => (!p.needs || can(role, p.needs)) && (!p.to.startsWith('/r/') || has.has(p.to.slice(3)))) })).filter((g) => g.pages.length)
  const at = here.startsWith('/users/') ? '/r/users' : here.startsWith('/developers/') ? '/developers' : here
  const section = nav.find((g) => g.pages.some((p) => p.to === at))
  const items: Item[] = nav.flatMap((g) => g.pages.map((p) => ({ to: p.to, label: p.label, group: g.label, icon: g.icon })))
  const tabs = section && section.pages.length > 1 ? section.pages : null
  const tabRow = (cls: string) =>
    tabs && (
      <nav aria-label={section!.label} className={cx('flex items-stretch gap-6 overflow-x-auto [scrollbar-width:none]', cls)}>
        {tabs.map((p) => {
          const on = p.to === at
          return (
            <NavLink key={p.to} to={p.to} end ref={on ? (el) => el?.scrollIntoView({ block: 'nearest', inline: 'center' }) : undefined} aria-current={on ? 'page' : undefined} className={cx('relative flex shrink-0 items-center text-sm transition-colors', on ? 'font-semibold text-fg' : 'font-medium text-dim hover:text-fg')}>
              {p.label}
              {on && <span aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] rounded-t-full bg-acid" />}
            </NavLink>
          )
        })}
      </nav>
    )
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
      <summary aria-label="Your account" className="grid size-9 cursor-pointer list-none place-items-center rounded-full border border-line-strong bg-raise text-sm font-bold text-fg">
        {(email?.[0] ?? '?').toUpperCase()}
      </summary>
      <div className="absolute right-0 z-40 mt-2 w-72 rounded-3xl bg-panel p-2 text-[15px] ring-1 ring-line text-fg shadow-[var(--k-shadow-3)]">
        <div className="px-4 pt-3 pb-3">
          <p className="truncate font-semibold" title={email}>
            {email}
          </p>
          <p className="text-xs text-dim capitalize">{role}</p>
        </div>
        <button onClick={() => setDark(!dark)} className="flex h-12 w-full items-center gap-3 rounded-2xl px-4 text-left hover:bg-raise">
          {dark ? <Sun className="size-4 text-dim" /> : <Moon className="size-4 text-dim" />}
          {dark ? 'Light theme' : 'Dark theme'}
        </button>
        <button onClick={signOut} className="flex h-12 w-full items-center gap-3 rounded-2xl px-4 text-left text-bad hover:bg-bad/10">
          <LogOut className="size-4" />
          Sign out
        </button>
      </div>
    </details>
  )

  /** The rail. In the phone drawer the rows are the same, always wide. */
  const railOf = (drawer: boolean) => (
    <div className="flex h-full flex-col border-r border-rail-line bg-rail text-rail-fg">
      <div className={cx('flex h-[4.5rem] shrink-0 items-center gap-3 px-6', slim && 'justify-center px-0', drawer && 'pr-14')}>
        <img src="/favicon.svg" alt="" className="size-9 shrink-0" />
        {!slim && (
          <p className="leading-tight">
            <span className="block font-display text-lg font-semibold tracking-tight">Klyro</span>
            <span className={cx('block text-xs', network && network !== 'mainnet' ? 'font-semibold text-warn' : 'text-rail-dim')}>{!network || network === 'mainnet' ? 'Admin' : `Admin on ${network}`}</span>
          </p>
        )}
      </div>
      <nav aria-label="Admin" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2">
        <ul className="flex flex-col gap-0.5">
          {nav.map((g, i) => {
            const heads = g.group && g.group !== nav[i - 1]?.group
            const on = g === section
            const n = g.label === 'Inbox' ? waiting : null
            return (
              <li key={g.label}>
                {heads && (slim ? <hr className="mx-3 my-2.5 border-rail-line" /> : <p className="px-3 pt-5 pb-1.5 text-xs font-medium text-rail-dim">{g.group}</p>)}
                <NavLink
                  to={g.pages[0]!.to}
                  title={g.label}
                  aria-current={on ? 'true' : undefined}
                  className={cx('relative flex h-9 items-center gap-3 rounded-lg px-3 text-sm pointer-coarse:h-11 transition-colors', on ? 'bg-rail-raise font-semibold text-rail-fg' : 'font-medium text-rail-dim hover:bg-rail-raise/60 hover:text-rail-fg', slim && 'justify-center px-0')}
                >
                  <g.icon className={cx('size-[18px] shrink-0', on && 'text-acid')} strokeWidth={on ? 2.25 : 1.75} />
                  {!slim && <span className="flex-1 truncate">{g.label}</span>}
                  {!!n && (slim ? <span className="absolute top-1.5 right-3 size-2.5 rounded-full bg-acid ring-2 ring-rail" /> : <span className="min-w-5 rounded-full bg-acid px-1.5 text-center text-xs leading-5 font-bold text-on-acid num">{n}</span>)}
                </NavLink>
              </li>
            )
          })}
        </ul>
      </nav>
      {!slim && (
        <div className="shrink-0 border-t border-rail-line p-3">
          <Networks />
        </div>
      )}
    </div>
  )

  return (
    <div className={cx('min-h-dvh lg:grid', narrow ? 'lg:grid-cols-[5rem_minmax(0,1fr)]' : 'lg:grid-cols-[15.5rem_minmax(0,1fr)]')}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:shadow-lg">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh lg:block">{railOf(false)}</aside>

      {/* Phones and tablets: a slim bar, and the rail as a drawer. */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-panel px-3 lg:hidden">
        <button onClick={() => setMenu(true)} aria-label="Open menu" className="grid size-10 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg">
          <Menu className="size-5" />
        </button>
        <img src="/favicon.svg" alt="" className="size-6" />
        <span className="font-display text-[15px] font-semibold">Klyro Admin</span>
        <button onClick={() => setJump(true)} aria-label="Jump to" className="ml-auto grid size-10 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg">
          <Search className="size-4.5" />
        </button>
        <Refresh className="size-10" />
        <NavLink to="/inbox" aria-label={`Inbox${waiting ? `, ${waiting} waiting` : ''}`} className="relative grid size-10 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg">
          <Inbox className="size-4.5" />
          {!!waiting && <span className="absolute top-1 right-1 size-2 rounded-full bg-acid" />}
        </NavLink>
        {account}
      </header>
      {tabRow('h-11 border-b border-line bg-panel px-4 lg:hidden')}
      {menu && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMenu(false)} />
          <div role="dialog" aria-modal aria-label="Menu" className="absolute inset-y-0 left-0 w-[min(18rem,85vw)] shadow-[var(--k-shadow-3)]">
            <button onClick={() => setMenu(false)} aria-label="Close menu" className="absolute top-3.5 right-3 z-10 grid size-8 place-items-center rounded-md text-rail-dim hover:bg-rail-raise hover:text-rail-fg">
              <X className="size-4" />
            </button>
            {railOf(true)}
          </div>
        </div>
      )}

      <div className="min-w-0">
        <header className="sticky top-0 z-30 hidden h-[4.5rem] items-stretch gap-4 border-b border-line bg-ink pr-8 pl-5 text-sm lg:flex xl:pr-10">
          <button onClick={fold} aria-label={narrow ? 'Widen the sidebar' : 'Collapse the sidebar'} className="grid size-9 shrink-0 place-items-center self-center rounded-lg text-dim hover:bg-raise hover:text-fg">
            <PanelLeft className="size-[18px]" />
          </button>
          {tabRow('min-w-0 flex-1') || <span className="flex-1" />}
          <button onClick={() => setJump(true)} aria-label="Search" className="flex h-10 shrink-0 items-center gap-2.5 self-center rounded-full border border-line-strong bg-panel px-3.5 text-dim hover:text-fg xl:w-72">
            <Search className="size-4" />
            <span className="hidden flex-1 text-left xl:block">Search anything</span>
            <kbd className="hidden rounded-md bg-raise px-1.5 font-sans text-xs font-medium xl:block">Ctrl K</kbd>
          </button>
          <div className="flex shrink-0 items-center gap-2 self-center">
            <Refresh className="size-9" />
            <NavLink to="/inbox" aria-label={`Inbox${waiting ? `, ${waiting} waiting` : ''}`} className="relative grid size-9 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg">
              <Inbox className="size-4.5" />
              {!!waiting && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-acid" />}
            </NavLink>
            {account}
          </div>
        </header>
        <main id="main" className="px-4 py-6 sm:px-6 lg:px-8 lg:py-9 xl:px-10">
          <div className="mx-auto max-w-[120rem]">
            <Boundary key={here}>
              <Suspense fallback={<Sk className="h-64 w-full rounded-xl" />}>
                <Outlet />
              </Suspense>
            </Boundary>
          </div>
        </main>
      </div>

      {jump && <Jump items={items} onClose={() => setJump(false)} />}
    </div>
  )
}

type Found = { to: string; label: string; hint: string; icon?: typeof Users }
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
    ...(STELLAR_ADDR.test(t) ? [{ to: `/users/${t}`, label: `Open wallet ${t.slice(0, 6)}…${t.slice(-6)}`, hint: 'Wallet', icon: Users }] : []),
    ...found,
    ...pages.map((x) => ({ to: x.to, label: x.label, hint: x.group === x.label ? '' : x.group, icon: x.icon })),
  ]
  useEffect(() => setI(0), [q])
  const go = (to: string) => (nav(to), onClose())
  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal aria-label="Jump to">
      <div className="absolute inset-0 bg-[rgb(15_11_8/0.62)]" onClick={onClose} />
      <div className="relative w-full max-w-xl overflow-hidden rounded-[28px] bg-panel shadow-[var(--k-shadow-3)]">
        <div className="flex items-center gap-3.5 border-b border-line px-6">
          <Search className="size-5 text-dim" />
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
            className="h-16 min-w-0 flex-1 bg-transparent text-lg placeholder:text-faint focus:outline-none"
          />
          <button onClick={onClose} className="h-8 rounded-full bg-raise px-3 text-xs font-semibold text-dim hover:text-fg">Esc</button>
        </div>
        <ul className="max-h-[52vh] overflow-y-auto p-3">
          {list.map((x, k) => (
            <li key={x.to + x.label + k}>
              <button
                onMouseEnter={() => setI(k)}
                onClick={() => go(x.to)}
                className={cx('flex h-13 w-full items-center gap-3.5 rounded-2xl px-3 text-left text-[15px]', k === i ? 'bg-raise text-fg' : 'text-fg')}
              >
                {(() => {
                  const Icon = x.icon ?? Search
                  return (
                    <span className={cx('grid size-9 shrink-0 place-items-center rounded-xl', k === i ? 'bg-acid text-on-acid' : 'bg-raise text-dim')}>
                      <Icon className="size-[18px]" />
                    </span>
                  )
                })()}
                <span className="flex-1 truncate font-medium">{x.label}</span>
                <span className="text-sm text-dim">{x.hint}</span>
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
    <div className="mb-5 flex flex-wrap items-end sm:mb-8 justify-between gap-4">
      <div className="min-w-0">
        {crumb && <div className="mb-2 text-sm text-dim">{crumb}</div>}
        <h1 className="font-display text-[28px] leading-[1.15] font-semibold tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-4xl">{title}</h1>
        {sub && <p className="mt-2.5 max-w-2xl text-[15px] text-dim">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}
