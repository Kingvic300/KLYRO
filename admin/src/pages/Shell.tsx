/** The console's frame: navigation, theme, and the page heading every page uses. */
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ArrowDownToLine, ArrowLeftRight, ChartColumn, ClipboardList, Code2, CornerDownLeft, MessageSquare, Receipt, Scale, Shuffle, Store, TriangleAlert, Gauge, Inbox, LogOut, Menu, Moon, PanelLeft, Search, Server, ShieldCheck, Sun, Users, Wallet, X } from 'lucide-react'
import { api, setSession, type Row } from '../lib/api'
import { useAdmin } from '../lib/context'
import { STELLAR_ADDR } from '../lib/format'
import { Boundary } from '../components/Boundary'
import { cx, Sk } from '../components/ui'

type Section = { group: string; label: string; icon: typeof Users; to: string }
/** Every page has its own row, grouped by the kind of work, like the StakeSync admin. */
const NAV: Section[] = [
  { group: '', label: 'Overview', icon: Gauge, to: '/' },
  { group: '', label: 'Analytics', icon: ChartColumn, to: '/analytics' },
  { group: 'Queues', label: 'Inbox', icon: Inbox, to: '/inbox' },
  { group: 'Queues', label: 'Support', icon: MessageSquare, to: '/r/support' },
  { group: 'Queues', label: 'Disputes', icon: Scale, to: '/r/disputes' },
  { group: 'Platform', label: 'Users', icon: Users, to: '/r/users' },
  { group: 'Platform', label: 'Merchants', icon: Store, to: '/r/merchants' },
  { group: 'Platform', label: 'Developers', icon: Code2, to: '/developers' },
  { group: 'Money', label: 'All transactions', icon: ArrowLeftRight, to: '/transactions' },
  { group: 'Money', label: 'Deposits', icon: ArrowDownToLine, to: '/transactions/deposits' },
  { group: 'Money', label: 'Cross-chain', icon: Shuffle, to: '/transactions/cross-chain' },
  { group: 'Money', label: 'Bills', icon: Receipt, to: '/transactions/bills' },
  { group: 'Money', label: 'Treasury', icon: Wallet, to: '/treasury' },
  { group: 'System', label: 'Server logs', icon: Server, to: '/system' },
  { group: 'System', label: 'Errors', icon: TriangleAlert, to: '/errors' },
  { group: 'Governance', label: 'Staff and roles', icon: ShieldCheck, to: '/staff' },
  { group: 'Governance', label: 'Audit log', icon: ClipboardList, to: '/r/audit' },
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

/** Whether each chain Klyro runs on is answering, at the foot of the sidebar. Checked every minute. */
function Networks() {
  const [list, setList] = useState<{ name: string; state: string; detail: string }[]>([])
  useEffect(() => {
    let live = true
    const load = () => api.health().then((h) => live && setList(h.checks.filter((c) => /RPC$|Horizon/.test(c.name))), () => {})
    load()
    const t = setInterval(load, 60_000)
    return () => ((live = false), clearInterval(t))
  }, [])
  if (!list.length) return null
  const bad = list.filter((c) => c.state !== 'operational')
  return (
    <NavLink to="/system" className="group mx-3 mb-3 block shrink-0 rounded-lg px-3 py-2.5 hover:bg-raise [@media(max-height:780px)]:hidden">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-dim group-hover:text-fg">{bad.length ? `${bad.length} network${bad.length > 1 ? 's' : ''} need a look` : 'All networks up'}</p>
        <span className="flex -space-x-1">
          {list.map((c) => (
            <span key={c.name} className={cx('size-2.5 rounded-full ring-2 ring-ink', c.state === 'down' ? 'bg-dot-bad' : c.state === 'degraded' ? 'bg-dot-warn' : 'bg-dot-ok')} />
          ))}
        </span>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-faint">
        {list.map((c) => (
          <li key={c.name} title={`${c.name}: ${c.state}. ${c.detail}`} className={cx(c.state === 'down' ? 'text-bad' : c.state === 'degraded' && 'text-warn')}>
            {c.name.replace(/ RPC$/, '').replace('Stellar Horizon', 'Horizon')}
          </li>
        ))}
      </ul>
    </NavLink>
  )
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
  const nav = NAV.filter((g) => !g.to.startsWith('/r/') || has.has(g.to.slice(3)))
  const at = here.startsWith('/users/') ? '/r/users' : here
  const section = nav.find((g) => g.to === at)
  const items: Item[] = nav.map((g) => ({ to: g.to, label: g.label, group: g.group || g.label }))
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
      <summary aria-label="Your account" className="grid size-9 cursor-pointer list-none place-items-center rounded-full border border-line-strong bg-raise text-[13px] font-bold text-fg">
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
          {dark ? <Sun className="size-4 text-dim" /> : <Moon className="size-4 text-dim" />}
          {dark ? 'Light theme' : 'Dark theme'}
        </button>
        <button onClick={signOut} className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-bad hover:bg-bad/10">
          <LogOut className="size-4" />
          Sign out
        </button>
      </div>
    </details>
  )

  /** The sidebar. In the phone drawer the rows are full-size touch targets and the list scrolls. */
  const railOf = (drawer: boolean) => (
    <div className="flex h-full flex-col border-r border-line bg-ink">
      <div className={cx('flex h-16 shrink-0 items-center gap-2.5 px-5', slim && 'justify-center px-0', drawer && 'pr-14')}>
        <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
        {!slim && (
          <p className="flex items-baseline gap-1.5">
            <span className="font-display text-lg font-semibold tracking-tight">Klyro</span>
            <span className="text-xs font-medium text-faint">Admin</span>
          </p>
        )}
        {!slim && network && (
          <span title={`Connected to ${network}`} className={cx('ml-auto flex items-center gap-1.5 text-[11px] font-semibold capitalize', network === 'mainnet' ? 'text-mint' : 'text-warn')}>
            <span className={cx('size-1.5 rounded-full', network === 'mainnet' ? 'bg-dot-ok' : 'bg-dot-warn')} />
            {network}
          </span>
        )}
      </div>
      <nav aria-label="Admin" className={cx('flex min-h-0 flex-1 flex-col px-3 pb-2', drawer ? 'gap-4 overflow-y-auto overscroll-contain' : 'gap-[min(1rem,1.4dvh)] overflow-hidden')}>
        {[...new Set(nav.map((g) => g.group))].map((group) => (
          <div key={group}>
            {group && !slim && <p className="px-3 pb-1 text-[11px] leading-4 font-semibold tracking-wider text-faint uppercase">{group}</p>}
            {group && slim && <div className="mx-auto mb-1 h-px w-6 bg-line" />}
            <ul className="flex flex-col gap-px">
              {nav
                .filter((g) => g.group === group)
                .map((g) => {
                  const on = g === section
                  return (
                    <li key={g.label}>
                      <NavLink
                        to={g.to}
                        end
                        title={g.label}
                        aria-current={on ? 'page' : undefined}
                        className={cx(
                          'relative flex items-center gap-3 rounded-lg px-3 text-sm leading-none transition-colors',
                          drawer ? 'h-11' : 'h-[clamp(1.5rem,3.6dvh,2.25rem)]',
                          on ? 'bg-panel font-semibold text-fg shadow-[var(--k-shadow-1)] ring-1 ring-line' : 'font-medium text-dim hover:bg-raise/70 hover:text-fg',
                          slim && 'justify-center px-0',
                        )}
                      >
                        {on && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-acid" />}
                        <g.icon className={cx('size-[17px] shrink-0', on ? 'text-acid-ink' : 'text-faint')} strokeWidth={on ? 2.25 : 1.75} />
                        {!slim && <span className="flex-1 truncate">{g.label}</span>}
                        {!slim && g.label === 'Inbox' && !!waiting && <span className="min-w-5 rounded-full bg-acid px-1.5 text-center text-[11px] leading-5 font-bold text-on-acid num">{waiting}</span>}
                        {slim && g.label === 'Inbox' && !!waiting && <span className="absolute top-1 right-2 size-2 rounded-full bg-acid" />}
                      </NavLink>
                    </li>
                  )
                })}
            </ul>
          </div>
        ))}
      </nav>
      {!slim && !drawer && (
        <div className="border-t border-line pt-2">
          <Networks />
        </div>
      )}
    </div>
  )

  return (
    <div className={cx('min-h-dvh lg:grid', narrow ? 'lg:grid-cols-[4.5rem_minmax(0,1fr)]' : 'lg:grid-cols-[16rem_minmax(0,1fr)]')}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:shadow-lg">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh lg:block">{railOf(false)}</aside>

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
          <div role="dialog" aria-modal aria-label="Menu" className="absolute inset-y-0 left-0 w-[min(18rem,85vw)] shadow-[var(--k-shadow-3)]">
            <button onClick={() => setMenu(false)} aria-label="Close menu" className="absolute top-3.5 right-3 z-10 grid size-8 place-items-center rounded-md text-rail-dim hover:bg-rail-raise hover:text-rail-fg">
              <X className="size-4" />
            </button>
            {railOf(true)}
          </div>
        </div>
      )}

      <div className="min-w-0">
        <header className="sticky top-0 z-30 hidden h-16 items-center gap-3 border-b border-line bg-ink/90 px-12 text-sm backdrop-blur lg:flex">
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
          <button onClick={() => setJump(true)} className="flex h-10 w-[min(26rem,40vw)] shrink-0 items-center gap-2.5 rounded-full border border-line-strong bg-panel px-4 text-dim hover:text-fg">
            <Search className="size-4 text-faint" />
            <span className="flex-1 text-left">Search users, transactions, apps</span>
            <kbd className="rounded-md bg-panel px-1.5 text-xs font-semibold ring-1 ring-line">Ctrl K</kbd>
          </button>
          <div className="flex flex-1 items-center justify-end gap-2">
            <NavLink to="/inbox" aria-label={`Inbox${waiting ? `, ${waiting} waiting` : ''}`} className="relative grid size-9 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg">
              <Inbox className="size-4.5" />
              {!!waiting && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-acid" />}
            </NavLink>
            {account}
          </div>
        </header>
        <main id="main" className="px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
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
          <kbd className="rounded border border-line px-1.5 font-mono text-xs text-faint">Esc</kbd>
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
    <div className="mb-5 flex flex-wrap items-end sm:mb-8 justify-between gap-4">
      <div className="min-w-0">
        {crumb && <div className="mb-1.5 text-[12px] text-dim">{crumb}</div>}
        <h1 className="font-display text-2xl leading-tight font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-[28px]">{title}</h1>
        {sub && <p className="mt-2 max-w-2xl text-base text-dim">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}
