import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeftRight, Banknote, Boxes, ChartLine, ChevronRight, Code2, CornerDownLeft, Database, Download, Gauge, HandCoins, Inbox, KeyRound, Landmark, LogOut, Menu, MessageSquareWarning, Moon, PanelLeft, ReceiptText, ScrollText, Search, Server, ShieldCheck, Shuffle, Store, Sun, Upload, Users, Wallet, Webhook, X } from 'lucide-react'
import { api, setSession, type Row } from '../lib/api'
import { useAdmin } from '../lib/context'
import { STELLAR_ADDR } from '../lib/format'
import { cx, Sk } from '../components/ui'

/** The menu, by the job being done. A group can be folded away; All data holds every other table. */
const NAV: { group: string; items: { label: string; to: string; icon: typeof Users }[] }[] = [
  {
    group: 'Workspace',
    items: [
      { label: 'Overview', to: '/', icon: Gauge },
      { label: 'Inbox', to: '/inbox', icon: Inbox },
      { label: 'Analytics', to: '/analytics', icon: ChartLine },
      { label: 'Users', to: '/r/users', icon: Users },
      { label: 'Merchants', to: '/r/merchants', icon: Store },
    ],
  },
  {
    group: 'Financial operations',
    items: [
      { label: 'Transactions', to: '/transactions', icon: ArrowLeftRight },
      { label: 'Deposits', to: '/r/deposits', icon: Download },
      { label: 'Withdrawals', to: '/transactions?type=cashout', icon: Upload },
      { label: 'Treasury', to: '/treasury', icon: Wallet },
      { label: 'Naira purchases', to: '/r/onramp', icon: Banknote },
      { label: 'Naira cash-outs', to: '/r/cashout', icon: Landmark },
      { label: 'Cross-chain', to: '/cross-chain', icon: Shuffle },
      { label: 'Bills', to: '/r/bills', icon: ReceiptText },
      { label: 'Payment requests', to: '/r/payments', icon: HandCoins },
      { label: 'Disputes', to: '/r/disputes', icon: MessageSquareWarning },
    ],
  },
  {
    group: 'Platform',
    items: [
      { label: 'Developers', to: '/r/dev_accounts', icon: Code2 },
      { label: 'Apps', to: '/r/apps', icon: Boxes },
      { label: 'Access requests', to: '/r/dev_requests', icon: KeyRound },
      { label: 'Webhooks', to: '/r/webhooks', icon: Webhook },
      { label: 'Server', to: '/system', icon: Server },
      { label: 'All data', to: '/data', icon: Database },
    ],
  },
  {
    group: 'Administration',
    items: [
      { label: 'Staff and permissions', to: '/staff', icon: ShieldCheck },
      { label: 'Audit log', to: '/r/audit', icon: ScrollText },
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
  const { pathname: here, search } = useLocation()
  const [menu, setMenu] = useState(false)
  const [jump, setJump] = useState(false)
  const [dark, setDark] = useTheme()
  const waiting = useWaiting()
  const loc = useLocation()
  useEffect(() => setMenu(false), [loc.pathname])

  const has = useMemo(() => new Set(resources.map((r) => r.key)), [resources])
  const nav = NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.to.startsWith('/r/') || has.has(i.to.slice(3))) }))
  // The search box finds every page and table, not only the ones in the menu.
  const items: Item[] = useMemo(() => {
    const menu = NAV.flatMap((g) => g.items.map((i) => ({ to: i.to, label: i.label, group: g.group })))
    const seen = new Set(menu.map((i) => i.to))
    return [...menu, ...resources.map((r) => ({ to: `/r/${r.key}`, label: r.label, group: r.group })).filter((i) => !seen.has(i.to))]
  }, [resources])
  const [closed, setClosed] = useState<string[]>(() => JSON.parse(localStorage.getItem('klyro.admin.closed') ?? '[]'))
  const toggle = (g: string) =>
    setClosed((c) => {
      const next = c.includes(g) ? c.filter((x) => x !== g) : [...c, g]
      localStorage.setItem('klyro.admin.closed', JSON.stringify(next))
      return next
    })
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

  const link = ({ isActive }: { isActive: boolean }) =>
    cx(
      'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors',
      isActive ? 'bg-rail-raise font-semibold text-rail-fg shadow-[inset_2px_0_0_var(--k-accent)]' : 'text-rail-dim hover:bg-rail-raise/60 hover:text-rail-fg',
    )

  const rail = (
    <div className="flex h-full flex-col bg-rail text-rail-fg">
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
        <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
        <div className={cx('min-w-0 leading-tight', slim && 'hidden')}>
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
          <Search className="size-3.5 shrink-0" />
          {!slim && <span className="flex-1 text-left">Search</span>}
          {!slim && <kbd className="rounded border border-rail-line px-1 font-mono text-[10px]">/</kbd>}
        </button>
      </div>

      <nav aria-label="Admin" className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {nav.map(({ group, items: list }) => {
          const shut = !slim && closed.includes(group)
          return (
            <div key={group} className="mb-4">
              {!slim && (
                <button onClick={() => toggle(group)} aria-expanded={!shut} className="mb-1 flex w-full items-center justify-between px-2.5 text-[11px] font-semibold text-rail-dim/70 hover:text-rail-fg">
                  {group}
                  <ChevronRight className={cx('size-3 transition-transform', !shut && 'rotate-90')} />
                </button>
              )}
              {!shut && (
                <div className="space-y-px">
                  {list.map((i) => (
                    <NavLink key={i.to} to={i.to} end={i.to === '/'} title={i.label} className={({ isActive }) => link({ isActive: i.to.includes('?') ? here + search === i.to : (isActive && !list.some((o) => o.to === here + search)) || (i.to === '/r/users' && here.startsWith('/users/')) })}>
                      <i.icon className="size-4 shrink-0" />
                      {!slim && <span className="flex-1 truncate">{i.label}</span>}
                      {!slim && i.to === '/inbox' && !!waiting && <span className="rounded-full bg-acid px-1.5 text-[11px] leading-[18px] font-bold text-on-acid num">{waiting}</span>}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </nav>

      <div className="border-t border-rail-line p-3">
        <div className={cx('flex items-center gap-2.5 rounded-md px-1.5 py-1', slim && 'flex-col')}>
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-rail-raise text-[12px] font-semibold">{(email?.[0] ?? '?').toUpperCase()}</span>
          <span className={cx('min-w-0 flex-1 truncate text-[12px] text-rail-dim', slim && 'hidden')} title={email}>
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
    <div className={cx('min-h-dvh lg:grid', narrow ? 'lg:grid-cols-[4rem_minmax(0,1fr)]' : 'lg:grid-cols-[15rem_minmax(0,1fr)]')}>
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
          <button onClick={fold} aria-label={narrow ? 'Widen the sidebar' : 'Collapse the sidebar'} className="-ml-6 grid size-8 place-items-center rounded-md text-dim hover:bg-raise hover:text-fg">
            <PanelLeft className="size-4" />
          </button>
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
        <main id="main" className="px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
          <div className="mx-auto max-w-[90rem]">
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
  if (path === '/') return ['Overview']
  if (path === '/inbox') return ['Inbox']
  if (path === '/analytics') return ['Analytics']
  if (path === '/r/users') return ['Users']
  if (path.startsWith('/users/')) return ['Users', `${path.slice(7, 13)}…${path.slice(-6)}`]
  if (path === '/transactions') return ['Financial operations', 'Transactions']
  const hit = items.find((i) => i.to === path)
  return hit ? [hit.group, hit.label] : []
}

type Found = { to: string; label: string; hint: string }
const HINT: Record<string, string> = { users: 'User', events: 'Transaction', payments: 'Payment request', deposits: 'Deposit', cashout: 'Cash-out', onramp: 'Purchase', disputes: 'Dispute', merchants: 'Merchant', apps: 'App' }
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
