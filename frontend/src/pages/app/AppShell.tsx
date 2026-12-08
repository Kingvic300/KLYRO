import { useEffect, useState } from 'react'
import { NavLink, useLocation, useNavigate, useOutlet } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowLeftRight,
  Banknote,
  Code2,
  PieChart,
  QrCode,
  BookUser,
  History,
  Gift,
  AtSign,
  Users,
  ChevronRight,
  Bot,
  LayoutGrid,
  Lock,
  MoreHorizontal,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  TrendingUp,
  X,
  LineChart,
  FileText,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { HomeIcon, ReceiveIcon, SendIcon } from '../../components/NavIcons'
import { ApprovalHost } from '../../components/Approval'
import { StellarReviewHost } from '../../components/StellarReview'
import { HandoffApprover } from '../../components/HandoffApprover'
import { PhoneConfirmHost } from '../../components/PhoneConfirm'
import { ApprovalInbox } from '../../components/ApprovalInbox'
import { ScanButton } from '../../components/ScanSheet'
import { CommandPalette, type Command } from '../../components/CommandPalette'
import { OfflineBar } from '../../components/OfflineBar'
import { BalanceEye, Money } from '../../components/Privacy'
import { fmtNgn, useWorth } from '../../lib/worth'
import { Mark } from '../../components/Logo'
import { AnimatedNumber, CopyText, cx, ease, stagger } from '../../components/ui'
import { short } from '../../lib/bytes'
import { useStellarState } from '../../components/StellarGate'
import { cachedDeposit } from '../../lib/stellar'
import { fmtUsd } from '../../lib/solana'
import { getState, lock, sessionExpired, setState, useStore } from '../../lib/store'
import { SHORTCUTS, typing } from '../../lib/shortcuts'
import { toast } from '../../components/Toast'
import LockScreen from './LockScreen'
import { useIncomingAlerts } from '../../lib/incomingAlerts'
import { useRateAlertWatcher } from '../../lib/rateAlerts'
import { NotificationBell } from '../../components/NotificationBell'
import { useAppBadge } from '../../lib/appBadge'
import { PENDING_CLAIM } from '../Claim'
import Onboard from './Onboard'
import { Rail } from './Rail'
import { Avatar, haptic } from '../../components/Pro'
import { useMyUsername } from '../../components/Username'

type Item = { to: string; label: string; icon: LucideIcon; end?: boolean; match?: string[]; soon?: boolean }
/** The four things people do most. Everything else sits under More. */
const primary: Item[] = [
  { to: '/app', end: true, label: 'Home', icon: HomeIcon, match: ['/app/portfolio', '/app/networks', '/app/history', '/app/statement'] },
  { to: '/app/pay', label: 'Pay', icon: SendIcon, match: ['/app/requests', '/app/split', '/app/recurring', '/app/send'] },
  { to: '/app/receive', label: 'Receive', icon: ReceiveIcon },
  { to: '/app/buy', label: 'Naira', icon: Banknote, match: ['/app/cash-out', '/app/bills', '/app/stellar-bills'] },
]
const groups: { name: string; items: Item[] }[] = [
  {
    name: 'Apps',
    items: [
      { to: '/app/swap', label: 'Swap', icon: ArrowLeftRight },
      { to: '/app/earn', label: 'Earn', icon: TrendingUp },
      { to: '/app/dapps', label: 'dApps', icon: LayoutGrid },
      { to: '/app/rates', label: 'Dollar rate', icon: LineChart },
      { to: '/app/assistant', label: 'Assistant', icon: Bot },
    ],
  },
  {
    name: 'Account',
    items: [
      { to: '/app/contacts', label: 'Contacts', icon: BookUser, match: ['/app/people'] },
      { to: '/app/invite', label: 'Invite friends', icon: Gift },
      { to: '/app/security', label: 'Security', icon: ShieldCheck },
      { to: '/app/settings', label: 'Settings', icon: Settings },
      { to: '/app/connect', label: 'Developers', icon: Code2, match: ['/app/dev'] },
    ],
  },
]
const secondary = groups.flatMap((g) => g.items)
const all = [...primary, ...secondary]
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const commands: Command[] = [
  ...all.map((n) => ({ id: n.to, label: n.label, group: 'Pages', icon: n.icon, to: n.to })),
  { id: '/app/cash-out', label: 'Cash out', group: 'Pages', icon: Banknote, to: '/app/cash-out', keywords: 'naira bank offramp' },
  { id: '/app/bills', label: 'Bills and airtime', group: 'Pages', icon: Banknote, to: '/app/bills', keywords: 'naira electricity data tv' },
  { id: '/app/requests', label: 'Request money', group: 'Pages', icon: QrCode, to: '/app/requests', keywords: 'payment link invoice' },
  { id: '/app/recurring', label: 'Recurring payments', group: 'Pages', icon: QrCode, to: '/app/recurring', keywords: 'subscription schedule' },
  { id: '/app/split', label: 'Split a bill', group: 'Pages', icon: Users, to: '/app/split', keywords: 'share divide dinner group friends request' },
  { id: 'pay-link', label: 'Send money in a link', group: 'Pages', icon: Gift, to: '/app/pay?mode=link', keywords: 'claim gift link whatsapp share first person' },
  { id: 'username', label: 'Your @username', group: 'Pages', icon: AtSign, to: '/app/settings', keywords: 'name handle username pay me' },
  { id: '/app/statement', label: 'Monthly statement', group: 'Pages', icon: FileText, to: '/app/statement', keywords: 'statement pdf csv bank landlord visa export month download' },
  { id: 'rate-alert', label: 'Dollar rate alert', group: 'Pages', icon: LineChart, to: '/app/rates', keywords: 'naira dollar exchange rate alert usd ngn' },
  { id: 'history', label: 'Transaction history', group: 'Pages', icon: History, to: '/app/history', keywords: 'activity transactions payments money in out received sent pay again' },
  { id: '/app/portfolio', label: 'Tokens', group: 'Pages', icon: PieChart, to: '/app/portfolio', keywords: 'portfolio balances holdings profit allocation charts' },
  { id: '/app/networks', label: 'Networks', group: 'Pages', icon: PieChart, to: '/app/networks', keywords: 'chains ethereum solana sui starknet base health' },
]

/** Pages that share one sidebar item show these tabs at the top. */
const sections: { label: string; to: string; soon?: boolean }[][] = [
  [
    { label: 'Pay', to: '/app/pay' },
    { label: 'Request', to: '/app/requests' },
    { label: 'Split a bill', to: '/app/split' },
    { label: 'Recurring', to: '/app/recurring' },
  ],
  [
    { label: 'Tokens', to: '/app/portfolio' },
    { label: 'Networks', to: '/app/networks' },
  ],
  [
    { label: 'Klyro Connect', to: '/app/connect' },
    { label: 'Developer console', to: '/console' },
  ],
  [
    { label: 'Lock and limits', to: '/app/security' },
    { label: 'Paying', to: '/app/security/paying' },
    { label: 'Devices and apps', to: '/app/security/devices' },
    { label: 'Recovery', to: '/app/security/recovery' },
    { label: 'Activity', to: '/app/security/activity' },
  ],
  [
    { label: 'Buy', to: '/app/buy' },
    { label: 'Cash out', to: '/app/cash-out' },
    { label: 'Bills and airtime', to: '/app/bills', soon: true },
  ],

]

function PageTitle({ item, pathname, scrolled }: { item?: Item; pathname: string; scrolled?: boolean }) {
  if (!item) return <span className="hidden lg:block" />
  const sub = sections.find((g) => g.some((t) => t.to === pathname))?.find((t) => t.to === pathname)?.label
  return (
    <>
    {/* Phones: one quiet title, like an iOS navigation bar. Home shows the mark instead. */}
    <span className="lg:hidden">
      {item.to === '/app' ? (
        <Mark />
      ) : (
        // The page's own large heading names it; this small one fades in once that scrolls away (iOS).
        <span className={cx('block truncate text-[17px] font-semibold tracking-tight transition-opacity duration-200', scrolled ? 'opacity-100' : 'opacity-0')}>{item.label}</span>
      )}
    </span>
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
    </>
  )
}

function SectionTabs({ pathname }: { pathname: string }) {
  const set = sections.find((g) => g.some((t) => t.to === pathname))
  if (!set) return null
  return (
    <div className="-mx-5 mb-6 flex gap-x-1 overflow-x-auto border-b border-line px-5 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
      {set.map((t) => {
        const on = t.to === pathname
        return (
          <NavLink key={t.to} to={t.to} end className={cx('relative shrink-0 px-2.5 pb-3 pt-1 text-sm font-medium whitespace-nowrap transition-colors sm:px-4 sm:text-[15px]', on ? 'text-fg' : 'text-dim hover:text-fg')}>
            {t.label}
            {t.soon && <span className="ml-1.5 rounded-full bg-raise px-1.5 py-px align-middle text-[10px] font-medium text-faint">Soon</span>}
            {on && <motion.span layoutId="section-tab" className="absolute inset-x-2 -bottom-px h-[3px] rounded-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          </NavLink>
        )
      })}
    </div>
  )
}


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
  const [me] = useMyUsername()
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
        className={cx('flex h-10 items-center gap-2.5 rounded-full transition-colors max-sm:size-10 max-sm:justify-center sm:border sm:pr-3.5 sm:pl-1', open ? 'sm:border-fg sm:bg-panel max-sm:ring-2 max-sm:ring-fg/20' : 'sm:border-line sm:bg-panel sm:hover:border-line-strong')}
      >
        <Avatar seed={stellarAddress ?? account.passkey.label} name={account.passkey.label} size={32} />
        <span className="hidden text-left leading-tight sm:block">
          <span className="block max-w-32 truncate text-[13px] font-medium">{account.passkey.label}</span>
          <span className="block max-w-32 truncate text-[11px] text-dim">{me?.name ? `@${me.name}` : 'Get a @username'}</span>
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
              {/* Who */}
              <div className="flex items-center gap-3">
                <Avatar seed={stellarAddress ?? account.passkey.label} name={account.passkey.label} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{account.passkey.label}</span>
                  <span className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-dim">
                    <span className="size-1.5 rounded-full bg-mint" /> Stellar wallet
                  </span>
                </span>
                <BalanceEye tone="dark" />
              </div>

              {/* Balance */}
              <div className="mt-4 rounded-2xl bg-raise/70 p-4">
                <p className="text-xs text-dim">Total balance</p>
                <p className="mt-1 truncate font-display text-[32px] leading-none font-semibold tabular-nums">
                  <Money dots="₦••••••">{bal}</Money>
                </p>
                <p className="mt-1 text-xs text-dim tabular-nums">
                  <Money dots="$••••">{usdLine}</Money>
                </p>
                {worth.rows.some((r) => r.amount > 0) && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {worth.rows
                      .filter((r) => r.amount > 0)
                      .map((r) => (
                        <span key={r.symbol} className="inline-flex items-center gap-1.5 rounded-full bg-panel px-2 py-1 text-xs tabular-nums">
                          <span className={cx('grid size-4 place-items-center rounded-full text-[6px] font-bold', r.symbol === 'USDC' ? 'bg-[#2775ca] text-white' : 'bg-fg text-ink')}>{r.symbol.slice(0, 4)}</span>
                          <Money dots="••••">{r.amount.toLocaleString(undefined, { maximumFractionDigits: r.symbol === 'USDC' ? 2 : 4 })}</Money> {r.symbol}
                        </span>
                      ))}
                  </div>
                )}
              </div>

              {/* Deposit details */}
              {stellarAddress && (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-2xl border border-line px-3.5 py-2.5">
                  <span className="min-w-0">
                    <span className="block text-[11px] text-faint">Deposit address</span>
                    {dep ? (
                      <CopyText value={`${dep.address}`} display={`${short(dep.address, 6)} · memo ${dep.memo}`} className="text-xs text-fg" />
                    ) : (
                      <span className="block text-xs text-dim">Loading…</span>
                    )}
                  </span>
                  <button onClick={() => nav('/app/receive')} className="shrink-0 rounded-full bg-raise px-2.5 py-1 text-[11px] font-medium text-dim hover:text-fg">
                    Show QR
                  </button>
                </div>
              )}
              {!stellarAddress && <p className="mt-2 text-xs text-dim">Setting up your wallet…</p>}

              {/* Shortcuts */}
              <div className="mt-4 grid grid-cols-4 gap-1">
                {[
                  { to: '/app/pay', icon: SendIcon, label: 'Pay', primary: true },
                  { to: '/app/requests', icon: ReceiveIcon, label: 'Request' },
                  { to: '/app/swap', icon: ArrowLeftRight, label: 'Swap' },
                  { to: '/app/bills', icon: ShoppingCart, label: 'Bills' },
                ].map((q, i) => (
                  <motion.button
                    key={q.to}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.05 + i * 0.04 }}
                    onClick={() => nav(q.to)}
                    className="group flex flex-col items-center gap-1.5 rounded-xl py-2 text-[11px] font-medium text-dim hover:text-fg"
                  >
                    <span className={cx('grid size-11 place-items-center rounded-full transition-transform group-hover:-translate-y-0.5 group-active:scale-95', q.primary ? 'bg-acid text-on-acid' : 'bg-raise text-fg')}>
                      <q.icon className="size-[18px]" strokeWidth={2} />
                    </span>
                    {q.label}
                  </motion.button>
                ))}
              </div>

              {/* Menu */}
              <div className="mt-3 border-t border-line pt-2">
                {[
                  { icon: Settings, label: 'Settings', onClick: () => nav('/app/settings') },
                  { icon: ShieldCheck, label: 'Security', onClick: () => nav('/app/security') },
                ].map((m) => (
                  <button key={m.label} onClick={m.onClick} className="flex h-10 w-full items-center gap-3 rounded-xl px-2 text-sm text-dim hover:bg-raise hover:text-fg">
                    <m.icon className="size-4" /> <span className="flex-1 text-left">{m.label}</span> <ChevronRight className="size-4 text-faint" />
                  </button>
                ))}
                <button onClick={lock} className="flex h-10 w-full items-center gap-3 rounded-xl px-2 text-sm text-dim hover:bg-raise hover:text-fg">
                  <Lock className="size-4" /> <span className="flex-1 text-left">Lock Klyro on this device</span>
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
  // Phones: the top bar turns to glass once content scrolls under it.
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 6)
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  const [palette, setPalette] = useState(false)
  const [help, setHelp] = useState(false)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setHelp(false)
        setPalette((p) => !p)
        return
      }
      // Single-key shortcuts: not while typing, not with a modifier, not over a dialog.
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || typing(e) || document.querySelector('[role="dialog"]')) return
      const sc = SHORTCUTS.find((x) => x.key.toLowerCase() === e.key.toLowerCase())
      if (!sc || getState().locked) return
      e.preventDefault()
      if (sc.to) nav(sc.to)
      else if (sc.action === 'hide') setState((st) => ({ ...st, hideBalance: !st.hideBalance }))
      else (setHelp(sc.action === 'help'), setPalette(true))
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [nav])
  useIdleLock(autoLock, !!account && !locked)
  useSessionExpiry(!!account && !locked)
  useIncomingAlerts(!!account && !locked)
  useRateAlertWatcher(!!account && !locked)
  useAppBadge(!!account && !locked)
  // Someone opened a claim link, then made a wallet to claim it: go back to the link.
  const stellarReady = useStore((s) => !!s.stellar?.address)
  useEffect(() => {
    if (!account || locked || !stellarReady) return
    const hash = localStorage.getItem(PENDING_CLAIM)
    if (hash) {
      localStorage.removeItem(PENDING_CLAIM)
      nav(`/claim${hash}`)
    }
  }, [account, locked, stellarReady, nav])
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
      <Rail collapsed={collapsed} onToggle={toggle} pathname={pathname} />

      <div className="min-w-0 flex-1 pb-28 lg:pb-0">
        <OfflineBar />
        <div
          className={cx(
            'sticky top-0 z-30 transition-[background-color,border-color,backdrop-filter] duration-300 lg:px-5 lg:pt-3 2xl:px-13',
            // Phones: a full-width bar that turns to frosted glass once the page scrolls under it.
            'max-lg:border-b max-lg:pt-[env(safe-area-inset-top)]',
            scrolled ? 'max-lg:border-line max-lg:bg-panel/72 max-lg:backdrop-blur-2xl max-lg:backdrop-saturate-150' : 'max-lg:border-transparent',
          )}
        >
          <header className="flex h-14 items-center gap-3 px-4 sm:px-5 lg:h-16 lg:rounded-[20px] lg:border lg:border-line lg:bg-panel/80 lg:pr-2 lg:pl-4 lg:shadow-[var(--k-shadow)] lg:backdrop-blur-xl">
            <span className="min-w-0 flex-1 lg:flex-1">
              <PageTitle item={all.find(isActive)} pathname={pathname} scrolled={scrolled} />
            </span>
            <button
              onClick={() => setPalette(true)}
              className="group mx-auto hidden h-10 w-full max-w-sm items-center gap-2.5 rounded-full border border-line bg-ink/60 px-4 text-sm text-faint transition-colors hover:border-line-strong hover:text-dim md:flex"
            >
              <Search className="size-4" />
              <span className="flex-1 text-left">Search pages and actions</span>
              <kbd className="rounded-md border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px]">{isMac ? '⌘' : 'Ctrl'} K</kbd>
            </button>
            <div className="ml-auto flex shrink-0 items-center gap-1 lg:flex-1 lg:justify-end lg:gap-1.5">
              {/* Phones: the round buttons sit together in one glass capsule. */}
              <span className="flex items-center max-lg:rounded-full max-lg:border max-lg:border-line max-lg:bg-panel/70 max-lg:p-0.5 max-lg:backdrop-blur-xl">
                <button onClick={() => setPalette(true)} className="grid size-9 place-items-center rounded-full text-fg/80 hover:bg-raise md:hidden" aria-label="Search">
                  <Search className="size-[18px]" />
                </button>
                <ScanButton className="grid size-9 place-items-center rounded-full text-fg/80 hover:bg-raise hover:text-fg lg:size-10 lg:text-dim" />
                <span className="lg:hidden">
                  <NotificationBell />
                </span>
              </span>
              <span className="mx-1 hidden h-6 w-px bg-line lg:block" />
              <span className="hidden lg:block">
                <NotificationBell />
              </span>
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

      {/* Mobile tab bar: a floating glass capsule, and Pay as its own round button beside it. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex items-end gap-2.5 px-4 pb-[max(env(safe-area-inset-bottom),0.75rem)] lg:hidden">
        <nav className="pointer-events-auto relative grid h-[62px] flex-1 grid-cols-4 items-center rounded-full border border-white/10 bg-panel/70 p-1 shadow-[0_12px_40px_-12px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.08)] backdrop-blur-2xl backdrop-saturate-150">
          {[primary[0], primary[2], primary[3]].map((n) => {
            const active = isActive(n)
            return (
              <NavLink key={n.to} to={n.to} end={n.end} onClick={() => haptic()} className={cx('relative flex h-full flex-col items-center justify-center gap-0.5 rounded-full text-[10px] font-medium transition-colors', active ? 'text-fg' : 'text-dim')}>
                {active && <motion.span layoutId="tab-active" className="absolute inset-0 rounded-full bg-fg/[0.07]" transition={{ type: 'spring', stiffness: 520, damping: 38 }} />}
                <n.icon className={cx('relative size-[22px]', active && 'text-acid-ink')} strokeWidth={active ? 2.2 : 1.7} />
                <span className="relative">{n.label}</span>
              </NavLink>
            )
          })}
          <button onClick={() => (haptic(), setMore(true))} className={cx('relative flex h-full flex-col items-center justify-center gap-0.5 rounded-full text-[10px] font-medium', secondary.some(isActive) ? 'text-fg' : 'text-dim')}>
            {secondary.some(isActive) && <span className="absolute inset-0 rounded-full bg-fg/[0.07]" />}
            <MoreHorizontal className="relative size-[22px]" strokeWidth={1.7} />
            <span className="relative">More</span>
          </button>
        </nav>
        <NavLink
          to={primary[1].to}
          onClick={() => haptic()}
          aria-label="Pay"
          className={cx(
            'pointer-events-auto grid size-[62px] shrink-0 place-items-center rounded-full bg-acid text-on-acid shadow-[0_12px_30px_-10px] shadow-acid/70 transition-transform active:scale-95',
            isActive(primary[1]) && 'ring-2 ring-fg/80 ring-offset-2 ring-offset-[var(--k-ink)]',
          )}
        >
          <span className="flex flex-col items-center gap-0.5">
            <SendIcon className="size-[22px]" strokeWidth={2.2} />
            <span className="text-[10px] font-semibold">Pay</span>
          </span>
        </NavLink>
      </div>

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
      <CommandPalette open={palette} help={help} onClose={() => (setPalette(false), setHelp(false))} pages={commands} />
      <ApprovalHost />
      <StellarReviewHost />
      <HandoffApprover />
      <PhoneConfirmHost />
      <ApprovalInbox />
    </div>
  )
}
