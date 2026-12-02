import { useEffect, useState, type CSSProperties } from 'react'
import { NavLink, useLocation, useNavigate, useOutlet } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowLeftRight,
  Banknote,
  Code2,
  PieChart,
  QrCode,
  BookUser,
  ChevronRight,
  Bot,
  LayoutGrid,
  Lock,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  TrendingUp,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { HomeIcon, ReceiveIcon, SendIcon } from '../../components/NavIcons'
import { ApprovalHost } from '../../components/Approval'
import { StellarReviewHost } from '../../components/StellarReview'
import { HandoffApprover } from '../../components/HandoffApprover'
import { ApprovalInbox } from '../../components/ApprovalInbox'
import { ScanButton } from '../../components/ScanSheet'
import { CommandPalette, type Command } from '../../components/CommandPalette'
import { BalanceEye, Money } from '../../components/Privacy'
import { fmtNgn, useWorth } from '../../lib/worth'
import { Logo, Mark } from '../../components/Logo'
import { AnimatedNumber, CopyText, ThemeToggle, cx, ease, stagger } from '../../components/ui'
import { short } from '../../lib/bytes'
import { useStellarState } from '../../components/StellarGate'
import { cachedDeposit } from '../../lib/stellar'
import { SoonTag } from '../../components/ComingSoon'
import { fmtUsd } from '../../lib/solana'
import { getState, lock, sessionExpired, useStore } from '../../lib/store'
import { toast } from '../../components/Toast'
import LockScreen from './LockScreen'
import Onboard from './Onboard'

type Item = { to: string; label: string; icon: LucideIcon; end?: boolean; match?: string[]; soon?: boolean }
const groups: { name: string; items: Item[] }[] = [
  {
    name: 'Wallet',
    items: [
      { to: '/app', end: true, label: 'Home', icon: HomeIcon, match: ['/app/portfolio', '/app/networks'] },
      { to: '/app/pay', label: 'Pay', icon: QrCode, match: ['/app/requests', '/app/recurring', '/app/stellar-bills'] },
      { to: '/app/send', label: 'Send', icon: SendIcon },
      { to: '/app/receive', label: 'Receive', icon: ReceiveIcon },
      { to: '/app/swap', label: 'Swap', icon: ArrowLeftRight },
    ],
  },
  {
    name: 'Apps',
    items: [
      { to: '/app/buy', label: 'Naira', icon: Banknote, match: ['/app/cash-out', '/app/bills'] },
      { to: '/app/earn', label: 'Earn', icon: TrendingUp },
      { to: '/app/dapps', label: 'dApps', icon: LayoutGrid },
      { to: '/app/assistant', label: 'Assistant', icon: Bot },
      { to: '/app/connect', label: 'Connect', icon: Code2, match: ['/app/dev'] },
    ],
  },
  {
    name: 'Account',
    items: [
      { to: '/app/security', label: 'Security', icon: ShieldCheck, match: ['/app/verify'] },
      { to: '/app/contacts', label: 'Contacts', icon: BookUser },
      { to: '/app/settings', label: 'Settings', icon: Settings },
    ],
  },
]
const all = groups.flatMap((g) => g.items)
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const commands: Command[] = [
  ...all.map((n) => ({ id: n.to, label: n.label, group: 'Pages', icon: n.icon, to: n.to })),
  { id: '/app/cash-out', label: 'Cash out', group: 'Pages', icon: Banknote, to: '/app/cash-out', keywords: 'naira bank offramp' },
  { id: '/app/bills', label: 'Bills and airtime', group: 'Pages', icon: Banknote, to: '/app/bills', keywords: 'naira electricity data tv' },
  { id: '/app/verify', label: 'Account tiers (NIN, BVN)', group: 'Pages', icon: ShieldCheck, to: '/app/verify', keywords: 'kyc nin bvn limits verify' },
  { id: '/app/requests', label: 'Request money', group: 'Pages', icon: QrCode, to: '/app/requests', keywords: 'payment link invoice' },
  { id: '/app/recurring', label: 'Recurring payments', group: 'Pages', icon: QrCode, to: '/app/recurring', keywords: 'subscription schedule' },
  { id: '/app/portfolio', label: 'Portfolio', group: 'Pages', icon: PieChart, to: '/app/portfolio', keywords: 'balances holdings' },
  { id: '/app/networks', label: 'Networks', group: 'Pages', icon: PieChart, to: '/app/networks', keywords: 'chains ethereum solana sui starknet base health' },
]

/** Pages that share one sidebar item show these tabs at the top. */
const sections: { label: string; to: string }[][] = [
  [
    { label: 'Pay', to: '/app/pay' },
    { label: 'Request', to: '/app/requests' },
    { label: 'Recurring', to: '/app/recurring' },
    { label: 'Airtime and bills', to: '/app/stellar-bills' },
  ],
  [
    { label: 'Portfolio', to: '/app' },
    { label: 'Networks', to: '/app/networks' },
  ],
  [
    { label: 'Klyro Connect', to: '/app/connect' },
    { label: 'Developer console', to: '/console' },
  ],
  [
    { label: 'Security', to: '/app/security' },
    { label: 'Account tiers', to: '/app/verify' },
  ],
  [
    { label: 'Buy', to: '/app/buy' },
    { label: 'Cash out', to: '/app/cash-out' },
    { label: 'Bills and airtime', to: '/app/bills' },
  ],

]

/** One short, dismissable tip about the most useful next security step. */
function Nudge() {
  const account = useStore((s) => s.account)!
  const guardians = useStore((s) => s.guardians)
  const [hidden, setHidden] = useState(() => sessionStorage.getItem('klyro.nudge') === '1')
  const tip =
    account.passkey.kind === 'browser'
      ? { title: 'Add a hardware passkey', body: 'Lifts the 100 USDC browser-key cap.', to: '/app/settings' }
      : guardians.length < 2
        ? { title: 'Add two guardians', body: 'So you can recover without a backup file.', to: '/app/recovery' }
        : null
  if (!tip || hidden) return null
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="relative mb-3 overflow-hidden rounded-[20px] bg-acid/20 p-4">
      <button
        onClick={() => (sessionStorage.setItem('klyro.nudge', '1'), setHidden(true))}
        className="absolute top-2.5 right-2.5 grid size-6 place-items-center rounded-full text-dim hover:bg-acid/30 hover:text-fg"
        aria-label="Dismiss tip"
      >
        <X className="size-3.5" />
      </button>
      <ShieldCheck className="size-5 text-acid-ink" strokeWidth={1.8} />
      <p className="mt-2 pr-4 text-sm font-semibold">{tip.title}</p>
      <p className="mt-0.5 text-xs leading-relaxed text-dim">{tip.body}</p>
      <NavLink to={tip.to} className="mt-3 inline-flex h-8 items-center rounded-full bg-fg px-3.5 text-xs font-medium text-ink">
        Set it up
      </NavLink>
    </motion.div>
  )
}

function PageTitle({ item, pathname }: { item?: Item; pathname: string }) {
  if (!item) return <span className="hidden lg:block" />
  const sub = sections.find((g) => g.some((t) => t.to === pathname))?.find((t) => t.to === pathname)?.label
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={pathname}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6 }}
        transition={{ duration: 0.2, ease }}
        className="hidden items-center gap-3 lg:flex"
      >
        <span className="grid size-9 place-items-center rounded-xl bg-acid text-on-acid">
          <item.icon className="size-[18px]" strokeWidth={2} />
        </span>
        <span className="font-display text-lg font-semibold tracking-tight">{item.label}</span>
        {sub && sub !== item.label && sub !== 'Overview' && (
          <>
            <ChevronRight className="size-4 text-faint" />
            <span className="text-[15px] font-medium text-dim">{sub}</span>
          </>
        )}
      </motion.div>
    </AnimatePresence>
  )
}

function SectionTabs({ pathname }: { pathname: string }) {
  const set = sections.find((g) => g.some((t) => t.to === pathname))
  if (!set) return null
  return (
    <div className="mb-6 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
      {set.map((t) => {
        const on = t.to === pathname
        return (
          <NavLink key={t.to} to={t.to} end className={cx('relative shrink-0 px-4 pb-3 pt-1 text-[15px] font-medium transition-colors', on ? 'text-fg' : 'text-dim hover:text-fg')}>
            {t.label}
            {on && <motion.span layoutId="section-tab" className="absolute inset-x-2 -bottom-px h-[3px] rounded-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          </NavLink>
        )
      })}
    </div>
  )
}

const tabs = ['/app', '/app/pay', '/app/swap', '/app/security']

/** Locks when the sign-in reaches its time limit, even if the page is in use. */
function useSessionExpiry(active: boolean) {
  useEffect(() => {
    if (!active) return
    const check = () => {
      const s = getState()
      if (s.account && !s.locked && sessionExpired(s)) {
        lock('auto')
        toast.info('Signed out for safety', `Your ${s.sessionMinutes >= 60 ? `${s.sessionMinutes / 60}-hour` : `${s.sessionMinutes}-minute`} sign-in ended. Unlock to keep going.`)
      }
    }
    check()
    const t = setInterval(check, 30_000)
    const vis = () => document.visibilityState === 'visible' && check()
    document.addEventListener('visibilitychange', vis)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [active])
}

function useIdleLock(minutes: number, active: boolean) {
  useEffect(() => {
    if (!active) return
    let t = setTimeout(() => lock('auto'), minutes * 60_000)
    const reset = () => {
      clearTimeout(t)
      t = setTimeout(() => lock('auto'), minutes * 60_000)
    }
    const ev = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    ev.forEach((e) => window.addEventListener(e, reset, { passive: true }))
    return () => {
      clearTimeout(t)
      ev.forEach((e) => window.removeEventListener(e, reset))
    }
  }, [minutes, active])
}

function AccountMenu() {
  const account = useStore((s) => s.account)!
  const { address: stellarAddress, state } = useStellarState()
  const worth = useWorth(state?.balances)
  const dep = cachedDeposit(stellarAddress ?? null)
  const [open, setOpen] = useState(false)
  const nav = useNavigate()
  const { pathname } = useLocation()
  useEffect(() => setOpen(false), [pathname])
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open])

  // Everything the wallet holds (XLM, USDC…), in naira; dollars underneath.
  const bal = worth.ngn === null ? (worth.usd === null ? '—' : `$${fmtUsd(worth.usd)}`) : <AnimatedNumber value={worth.ngn} format={fmtNgn} />
  const usdLine = worth.usd === null ? '—' : `$${fmtUsd(worth.usd)}`
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cx('flex h-10 items-center gap-2.5 rounded-full border pr-3.5 pl-1 transition-colors', open ? 'border-fg bg-panel' : 'border-line bg-panel hover:border-line-strong')}
      >
        <span className="grid size-8 place-items-center rounded-full bg-acid font-display text-sm font-bold text-on-acid">{account.passkey.label[0]?.toUpperCase()}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block max-w-32 truncate text-[13px] font-medium">{account.passkey.label}</span>
          <span className="block font-mono text-[11px] text-dim tabular-nums"><Money dots='₦••••'>{bal}</Money></span>
        </span>
      </button>
      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
            <motion.div
              role="dialog"
              aria-label="Wallet"
              initial={{ opacity: 0, y: -8, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.96 }}
              transition={{ duration: 0.2, ease }}
              style={{ transformOrigin: 'top right' }}
              className="theme-dark absolute top-12 right-0 z-50 w-[300px] rounded-[22px] border border-line bg-panel p-4 text-fg shadow-[0_24px_60px_-20px_rgb(0_0_0/0.5)]"
            >
              <div className="flex items-center gap-3">
                <span className="grid size-10 place-items-center rounded-full bg-acid font-display font-bold text-on-acid">{account.passkey.label[0]?.toUpperCase()}</span>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{account.passkey.label}</span>
                  {!stellarAddress ? (
                    <span className="block text-xs text-dim">Setting up your wallet…</span>
                  ) : dep ? (
                    <CopyText value={dep.address} display={`${short(dep.address, 6)} · memo ${dep.memo}`} className="text-xs text-dim" />
                  ) : (
                    <button onClick={() => nav('/app/receive')} className="block text-xs text-dim underline underline-offset-2">Your deposit address</button>
                  )}
                </span>
              </div>
              <div className="mt-5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-dim">Total balance</p>
                  <p className="mt-1 truncate font-display text-3xl leading-none font-semibold tabular-nums">
                    <Money dots='₦••••••'>{bal}</Money>
                  </p>
                  <p className="mt-1.5 text-xs text-dim tabular-nums">
                    <Money dots='$••••'>{usdLine}</Money>
                    {worth.rows.filter((r) => r.amount > 0).map((r) => (
                      <span key={r.symbol}> · <Money dots='••••'>{r.amount.toLocaleString(undefined, { maximumFractionDigits: r.symbol === 'USDC' ? 2 : 4 })}</Money> {r.symbol}</span>
                    ))}
                  </p>
                </div>
                <BalanceEye tone="dark" />
              </div>
              <div className="mt-5 grid grid-cols-4 gap-1">
                {[
                  { to: '/app/pay', icon: SendIcon, label: 'Pay' },
                  { to: '/app/requests', icon: ReceiveIcon, label: 'Request' },
                  { to: '/app/swap', icon: ArrowLeftRight, label: 'Swap' },
                  { to: '/app/stellar-bills', icon: ShoppingCart, label: 'Bills' },
                ].map((q, i) => (
                  <motion.button
                    key={q.to}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.05 + i * 0.04 }}
                    onClick={() => nav(q.to)}
                    className="group flex flex-col items-center gap-1.5 rounded-xl py-2 text-[11px] text-dim hover:bg-raise hover:text-fg"
                  >
                    <span className="grid size-10 place-items-center rounded-full bg-acid text-on-acid transition-transform group-hover:scale-110 group-active:scale-95">
                      <q.icon className="size-[18px]" strokeWidth={2} />
                    </span>
                    {q.label}
                  </motion.button>
                ))}
              </div>
              <div className="mt-4 flex gap-2 border-t border-line pt-4">
                <button onClick={() => nav('/app/settings')} className="flex h-9 flex-1 items-center justify-center gap-2 rounded-full bg-raise text-sm hover:text-fg">
                  <Settings className="size-4" /> Settings
                </button>
                <button onClick={lock} className="flex h-9 flex-1 items-center justify-center gap-2 rounded-full bg-raise text-sm hover:text-fg">
                  <Lock className="size-4" /> Lock
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  )
}

export default function AppShell() {
  useEffect(() => {
    import('../../lib/backend').then((b) => b.getProtocol()).catch(() => {})
    // Signed actions kept while the server was unreachable are retried (same idempotency key) until they expire.
    const t = setInterval(() => import('../../lib/backend').then((b) => b.flushQueue()).catch(() => {}), 15_000)
    return () => clearInterval(t)
  }, [])
  const account = useStore((s) => s.account)
  const locked = useStore((s) => s.locked)
  const autoLock = useStore((s) => s.autoLockMinutes)
  const { pathname } = useLocation()
  const outlet = useOutlet()
  const nav = useNavigate()
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('klyro.rail') === 'mini')
  const [more, setMore] = useState(false)
  const [palette, setPalette] = useState(false)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((p) => !p)
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])
  useIdleLock(autoLock, !!account && !locked)
  useSessionExpiry(!!account && !locked)
  useEffect(() => setMore(false), [pathname])

  if (!account) return <Onboard />
  if (locked) return <LockScreen />

  const isActive = (n: Item) => (n.end ? pathname === n.to : pathname.startsWith(n.to)) || !!n.match?.some((m) => pathname.startsWith(m))
  const toggle = () => {
    localStorage.setItem('klyro.rail', collapsed ? 'full' : 'mini')
    setCollapsed(!collapsed)
  }

  return (
    <div className="min-h-dvh lg:flex">
      {/* Desktop rail */}
      <motion.aside animate={{ width: collapsed ? 100 : 300 }} transition={{ type: 'spring', stiffness: 320, damping: 34 }} className="sticky top-0 hidden h-dvh shrink-0 p-3 lg:block">
        <div className="card flex h-full flex-col overflow-hidden rounded-[24px]">
          <div className={cx('flex h-16 shrink-0 items-center px-4', collapsed ? 'justify-center' : 'justify-between')}>
            {collapsed ? <Mark /> : <Logo to="/app" />}
            {!collapsed && (
              <button onClick={toggle} className="grid size-8 place-items-center rounded-lg text-faint hover:bg-raise hover:text-fg" aria-label="Collapse sidebar">
                <PanelLeftClose className="size-4" />
              </button>
            )}
          </div>

          {/* Rows shrink with the window so every item fits without scrolling. */}
          <nav className="mt-1 flex min-h-0 flex-1 flex-col overflow-hidden px-3 pb-3" style={{ '--row': `clamp(26px, calc((100dvh - 270px) / ${all.length}), 48px)` } as CSSProperties}>
            {groups.map((g) => {
              const tray = g.name === 'Account'
              return (
                <div key={g.name} className={cx(g.name === 'Apps' && 'mt-[min(20px,1.5dvh)]', tray && 'mt-auto pt-[min(20px,1.5dvh)]')}>
                  {tray && !collapsed && (
                    <div className="hidden [@media(min-height:1100px)]:block">
                      <Nudge />
                    </div>
                  )}
                  <div className={cx(tray && 'rounded-[20px] bg-raise/70 p-1.5')}>
                    {g.items.map((n) => {
                      const active = isActive(n)
                      return (
                        <NavLink
                          key={n.to}
                          to={n.to}
                          end={n.end}
                          title={collapsed ? n.label : undefined}
                          className={cx(
                            'group relative flex h-[var(--row)] items-center gap-3 rounded-2xl text-[15px] transition-colors',
                            !tray && 'mb-0.5',
                            collapsed ? 'justify-center' : 'px-1.5',
                            active ? 'font-semibold text-fg' : 'font-medium text-dim hover:text-fg',
                          )}
                        >
                          {active && (
                            <motion.span
                              layoutId="rail-active"
                              className={cx('absolute inset-0 rounded-2xl', tray ? 'bg-panel shadow-[var(--k-shadow)]' : 'bg-raise')}
                              transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                            />
                          )}
                          <span
                            className={cx(
                              'relative grid size-[min(36px,max(26px,calc(var(--row)-10px)))] shrink-0 place-items-center rounded-xl transition-all duration-300',
                              active ? 'bg-acid text-on-acid shadow-[0_8px_18px_-8px] shadow-acid-ink/60' : 'group-hover:-translate-y-0.5 group-hover:bg-raise',
                            )}
                          >
                            <n.icon className="size-[19px]" strokeWidth={active ? 2.1 : 1.7} />
                          </span>
                          {!collapsed && <span className="relative truncate">{n.label}</span>}
                          {!collapsed && n.soon && !active && <SoonTag />}
                          {!collapsed && active && <motion.span layoutId="rail-dot" className="relative mr-2 ml-auto size-1.5 rounded-full bg-acid-ink" />}
                        </NavLink>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </nav>

          <div className={cx('flex shrink-0 items-center gap-1.5 border-t border-line p-3', collapsed ? 'flex-col' : 'justify-between')}>
            {collapsed && (
              <button onClick={toggle} className="grid size-9 place-items-center rounded-full text-faint hover:bg-raise hover:text-fg" aria-label="Expand sidebar">
                <PanelLeftOpen className="size-4" />
              </button>
            )}
            <ThemeToggle />
            <button onClick={lock} className={cx('flex h-9 items-center justify-center gap-2 rounded-full text-sm text-dim transition-colors hover:bg-raise hover:text-fg', collapsed ? 'w-9' : 'px-3')} aria-label="Lock wallet">
              <Lock className="size-4" strokeWidth={1.7} />
              {!collapsed && 'Lock'}
            </button>
          </div>
        </div>
      </motion.aside>

      <div className="min-w-0 flex-1 pb-28 lg:pb-0">
        <div className="sticky top-0 z-30 px-3 pt-3 sm:px-5 2xl:px-13">
          <header className="flex h-16 items-center gap-3 rounded-[20px] border border-line bg-panel/80 pr-2 pl-3 shadow-[var(--k-shadow)] backdrop-blur-xl sm:pl-4">
            <span className="lg:hidden">
              <Mark />
            </span>
            <span className="min-w-0 lg:flex-1">
              <PageTitle item={all.find(isActive)} pathname={pathname} />
            </span>
            <button
              onClick={() => setPalette(true)}
              className="group mx-auto hidden h-10 w-full max-w-sm items-center gap-2.5 rounded-full border border-line bg-ink/60 px-4 text-sm text-faint transition-colors hover:border-line-strong hover:text-dim md:flex"
            >
              <Search className="size-4" />
              <span className="flex-1 text-left">Search pages and actions</span>
              <kbd className="rounded-md border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px]">{isMac ? '⌘' : 'Ctrl'} K</kbd>
            </button>
            <div className="ml-auto flex items-center gap-1.5 lg:flex-1 lg:justify-end">
              <button onClick={() => setPalette(true)} className="grid size-10 place-items-center rounded-full text-dim hover:bg-raise md:hidden" aria-label="Search">
                <Search className="size-[18px]" />
              </button>
              <ScanButton className="grid size-10 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" />
              <span className="mx-1 hidden h-6 w-px bg-line sm:block" />
              <BalanceEye className="size-10" />
              <AccountMenu />
            </div>
          </header>
        </div>
        <main className="w-full px-5 pt-4 pb-10 sm:px-8 2xl:px-16">
          <AnimatePresence mode="wait">
            <motion.div key={pathname} variants={stagger} initial="hidden" animate="show" exit={{ opacity: 0, y: -10, filter: 'blur(4px)', transition: { duration: 0.18, ease } }}>
              <SectionTabs pathname={pathname} />
              {outlet}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Mobile tab bar */}
      <nav className="fixed inset-x-3 bottom-3 z-30 grid grid-cols-5 rounded-2xl border border-line bg-panel/90 p-1.5 shadow-[var(--k-shadow)] backdrop-blur-xl lg:hidden" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
        {tabs.map((t) => {
          const n = all.find((x) => x.to === t)!
          const active = isActive(n)
          return (
            <NavLink key={n.to} to={n.to} end={n.end} className={cx('relative flex h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-medium', active ? 'text-on-acid' : 'text-dim')}>
              {active && <motion.span layoutId="tab-active" className="absolute inset-0 rounded-xl bg-acid" transition={{ type: 'spring', stiffness: 460, damping: 36 }} />}
              <n.icon className="relative size-5" strokeWidth={1.7} />
              <span className="relative">{n.label}</span>
            </NavLink>
          )
        })}
        <button onClick={() => setMore(true)} className={cx('relative flex h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-medium', !tabs.some((t) => pathname === t) ? 'bg-fg text-ink' : 'text-dim')}>
          <MoreHorizontal className="size-5" strokeWidth={1.7} />
          More
        </button>
      </nav>

      <AnimatePresence>
        {more && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMore(false)} className="fixed inset-0 z-40 bg-ink/60 backdrop-blur-sm lg:hidden" />
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', stiffness: 320, damping: 34 }}
              drag="y"
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0, bottom: 0.6 }}
              onDragEnd={(_, i) => i.offset.y > 100 && setMore(false)}
              className="card fixed inset-x-0 bottom-0 z-50 max-h-[80dvh] overflow-y-auto rounded-b-none rounded-t-[28px] p-5 pb-10 lg:hidden"
            >
              <div className="mx-auto mb-4 h-1.5 w-10 rounded-full bg-line-strong" />
              <button onClick={() => setMore(false)} className="absolute top-4 right-4 grid size-9 place-items-center rounded-full bg-raise" aria-label="Close">
                <X className="size-4" />
              </button>
              {groups.map((g, gi) => (
                <div key={g.name} className="mt-4 first:mt-0">
                  <p className="mb-2 text-xs font-medium text-faint">{g.name}</p>
                  <div className="grid grid-cols-4 gap-2">
                    {g.items.map((n, i) => (
                      <motion.button
                        key={n.to}
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.03 * (gi * 4 + i) }}
                        onClick={() => nav(n.to)}
                        className={cx('flex flex-col items-center gap-1.5 rounded-2xl p-2 text-center text-[11px]', isActive(n) ? 'bg-acid text-on-acid' : 'bg-raise')}
                      >
                        <n.icon className="size-5" strokeWidth={1.7} />
                        <span className="leading-tight">{n.label}</span>
                        {n.soon && <span className="text-[9px] text-faint">Soon</span>}
                      </motion.button>
                    ))}
                  </div>
                </div>
              ))}
              <button onClick={lock} className="mt-6 flex w-full items-center justify-center gap-2 rounded-full border border-line py-3 text-sm">
                <Lock className="size-4" /> Lock wallet
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>
      <CommandPalette open={palette} onClose={() => setPalette(false)} pages={commands} />
      <ApprovalHost />
      <StellarReviewHost />
      <HandoffApprover />
      <ApprovalInbox />
    </div>
  )
}
