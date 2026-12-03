import type { CSSProperties } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { motion } from 'motion/react'
import { AlertTriangle, ArrowLeftRight, Banknote, BookUser, Bot, ChevronRight, Code2, Gift, LayoutGrid, LineChart, ListChecks, Lock, PanelLeftClose, PanelLeftOpen, Settings, ShieldCheck, TrendingUp, type LucideIcon } from 'lucide-react'
import { HomeIcon, ReceiveIcon, SendIcon } from '../../components/NavIcons'
import { Logo, Mark } from '../../components/Logo'
import { BalanceEye, Money } from '../../components/Privacy'
import { useSetupSteps } from '../../components/SetupChecklist'
import { Avatar } from '../../components/Pro'
import { useStellarState } from '../../components/StellarGate'
import { daysLeft, useMyUsername } from '../../components/Username'
import { AnimatedNumber, ThemeToggle, cx } from '../../components/ui'
import { fmtUsd } from '../../lib/solana'
import { lock, useStore } from '../../lib/store'
import { fmtNgn, useWorth } from '../../lib/worth'

export type RailItem = { to: string; label: string; icon: LucideIcon; end?: boolean; match?: string[] }

/** Desktop sidebar. Pay is the one strong button; the rest are quiet rows. */
const main: RailItem[] = [
  { to: '/app', end: true, label: 'Home', icon: HomeIcon, match: ['/app/portfolio', '/app/networks', '/app/history', '/app/statement'] },
  { to: '/app/receive', label: 'Receive', icon: ReceiveIcon },
  { to: '/app/buy', label: 'Naira', icon: Banknote, match: ['/app/cash-out', '/app/bills', '/app/stellar-bills'] },
  { to: '/app/swap', label: 'Swap', icon: ArrowLeftRight },
  { to: '/app/earn', label: 'Earn', icon: TrendingUp },
  { to: '/app/rates', label: 'Dollar rate', icon: LineChart },
]
const explore: RailItem[] = [
  { to: '/app/dapps', label: 'dApps', icon: LayoutGrid },
  { to: '/app/assistant', label: 'Assistant', icon: Bot },
  { to: '/app/invite', label: 'Invite friends', icon: Gift },
]
const tray: RailItem[] = [
  { to: '/app/contacts', label: 'Contacts', icon: BookUser, match: ['/app/people'] },
  { to: '/app/security', label: 'Security', icon: ShieldCheck, match: ['/app/verify'] },
  { to: '/app/settings', label: 'Settings', icon: Settings },
]
const PAY_PATHS = ['/app/pay', '/app/requests', '/app/split', '/app/recurring', '/app/send']

export function Rail({ collapsed, onToggle, pathname }: { collapsed: boolean; onToggle: () => void; pathname: string }) {
  const isActive = (n: RailItem) => (n.end ? pathname === n.to : pathname.startsWith(n.to)) || !!n.match?.some((m) => pathname.startsWith(m))
  const paying = PAY_PATHS.some((p) => pathname.startsWith(p))

  const row = (n: RailItem) => {
    const active = isActive(n)
    return (
      <NavLink
        key={n.to}
        to={n.to}
        end={n.end}
        title={collapsed ? n.label : undefined}
        aria-current={active ? 'page' : undefined}
        className={cx(
          'group relative mb-0.5 flex h-[var(--row)] items-center gap-3 rounded-2xl text-[15px] transition-colors',
          collapsed ? 'justify-center' : 'px-1.5',
          active ? 'font-semibold text-fg' : 'font-medium text-dim hover:text-fg',
        )}
      >
        {active && <motion.span layoutId="rail-active" className="absolute inset-0 rounded-2xl bg-raise" transition={{ type: 'spring', stiffness: 460, damping: 36 }} />}
        <span className={cx('relative grid size-[min(34px,max(26px,calc(var(--row)-12px)))] shrink-0 place-items-center rounded-xl transition-colors', active ? 'bg-acid text-on-acid' : 'group-hover:bg-raise')}>
          <n.icon className="size-[18px]" strokeWidth={active ? 2.1 : 1.7} />
        </span>
        {!collapsed && <span className="relative truncate">{n.label}</span>}
      </NavLink>
    )
  }

  return (
    <motion.aside animate={{ width: collapsed ? 100 : 300 }} transition={{ type: 'spring', stiffness: 320, damping: 34 }} className="sticky top-0 hidden h-dvh shrink-0 p-3 lg:block">
      <div className="card flex h-full flex-col overflow-hidden rounded-[24px]">
        <div className={cx('flex h-16 shrink-0 items-center px-4', collapsed ? 'justify-center' : 'justify-between')}>
          {collapsed ? <Mark /> : <Logo to="/app" />}
          <button onClick={onToggle} className={cx('grid size-8 place-items-center rounded-lg text-faint hover:bg-raise hover:text-fg', collapsed && 'hidden')} aria-label="Collapse sidebar">
            <PanelLeftClose className="size-4" />
          </button>
        </div>

        <div className="space-y-3 px-3">
          <AccountCard collapsed={collapsed} />
          <Link
            to="/app/pay"
            aria-current={paying ? 'page' : undefined}
            title={collapsed ? 'Pay or send' : undefined}
            className={cx(
              'flex h-12 items-center justify-center gap-2 rounded-full bg-acid font-semibold text-on-acid shadow-[0_10px_24px_-12px] shadow-acid-ink/70 transition-transform hover:-translate-y-0.5 active:translate-y-0',
              collapsed ? 'mx-auto w-12' : 'w-full',
              paying && 'ring-2 ring-fg ring-offset-2 ring-offset-[var(--k-panel)]',
            )}
          >
            <SendIcon className="size-[18px]" strokeWidth={2.1} />
            {!collapsed && 'Pay or send'}
          </Link>
        </div>

        {/* Rows shrink with the window so everything fits without scrolling. */}
        <nav aria-label="Main" className="mt-4 flex min-h-0 flex-1 flex-col overflow-y-auto px-3 [scrollbar-width:none]" style={{ '--row': `clamp(30px, calc((100dvh - 470px) / ${main.length + explore.length}), 46px)` } as CSSProperties}>
          {main.map(row)}
          <div className="mt-3">
            {!collapsed && <p className="px-2 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">Explore</p>}
            {explore.map(row)}
          </div>
          {!collapsed && (
            <div className="mt-auto pt-4">
              <RailPrompt />
            </div>
          )}
        </nav>

        <div className="shrink-0 border-t border-line p-3">
          <div className={cx('grid gap-1', collapsed ? 'grid-cols-1' : 'grid-cols-3')}>
            {tray.map((n) => {
              const active = isActive(n)
              return (
                <NavLink
                  key={n.to}
                  to={n.to}
                  title={collapsed ? n.label : undefined}
                  aria-current={active ? 'page' : undefined}
                  className={cx('flex flex-col items-center gap-1 rounded-2xl py-2 text-[11px] font-medium transition-colors', active ? 'bg-raise text-fg' : 'text-dim hover:bg-raise hover:text-fg')}
                >
                  <n.icon className={cx('size-[18px]', active && 'text-acid-ink')} strokeWidth={active ? 2.1 : 1.7} />
                  {!collapsed && n.label}
                </NavLink>
              )
            })}
          </div>
          <div className={cx('mt-2 flex items-center gap-1', collapsed ? 'flex-col' : 'justify-between')}>
            {collapsed && (
              <button onClick={onToggle} className="grid size-9 place-items-center rounded-full text-faint hover:bg-raise hover:text-fg" aria-label="Expand sidebar">
                <PanelLeftOpen className="size-4" />
              </button>
            )}
            <span className={cx('flex items-center gap-1', collapsed && 'flex-col')}>
              <ThemeToggle />
              <NavLink
                to="/app/connect"
                title="Developers"
                className={({ isActive: on }) => cx('grid size-9 place-items-center rounded-full transition-colors hover:bg-raise hover:text-fg', on || pathname.startsWith('/app/dev') ? 'bg-raise text-fg' : 'text-faint')}
                aria-label="Developers"
              >
                <Code2 className="size-4" strokeWidth={1.7} />
              </NavLink>
            </span>
            <button onClick={lock} className={cx('flex h-9 items-center justify-center gap-2 rounded-full text-sm text-dim transition-colors hover:bg-raise hover:text-fg', collapsed ? 'w-9' : 'px-3')} aria-label="Lock wallet">
              <Lock className="size-4" strokeWidth={1.7} />
              {!collapsed && 'Lock'}
            </button>
          </div>
        </div>
      </div>
    </motion.aside>
  )
}

/** Who this wallet is and what it holds, in naira. Opens Settings (profile, username, phone). */
function AccountCard({ collapsed }: { collapsed: boolean }) {
  const account = useStore((s) => s.account)!
  const { state } = useStellarState()
  const worth = useWorth(state?.balances)
  const [me] = useMyUsername()
  const address = useStore((s) => s.stellar?.address)
  if (collapsed)
    return (
      <Link to="/app/settings" title={account.passkey.label} className="mx-auto block w-fit">
        <Avatar seed={address ?? account.passkey.label} name={account.passkey.label} size={48} />
      </Link>
    )
  const bal = worth.ngn === null ? (worth.usd === null ? '—' : `$${fmtUsd(worth.usd)}`) : <AnimatedNumber value={worth.ngn} format={fmtNgn} />
  return (
    <div className="rounded-[20px] bg-raise p-3.5">
      <Link to="/app/settings" className="flex items-center gap-2.5">
        <Avatar seed={address ?? account.passkey.label} name={account.passkey.label} size={36} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-semibold">{account.passkey.label}</span>
          <span className="block truncate text-xs text-dim">{me?.name ? `@${me.name}` : 'Get a @username'}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-faint" />
      </Link>
      <div className="mt-3 flex items-end justify-between gap-2">
        <span className="min-w-0">
          <span className="block text-[11px] text-dim">Balance</span>
          <span className="block truncate font-display text-xl font-semibold tabular-nums">
            <Money dots="₦••••••">{bal}</Money>
          </span>
        </span>
        <BalanceEye className="size-8" />
      </div>
    </div>
  )
}

/** One thing that needs doing, if any: an expiring username first, then setup. */
function RailPrompt() {
  const [me] = useMyUsername()
  const steps = useSetupSteps()
  const left = me?.name ? daysLeft(me) : null
  if (me?.name && left !== null && left <= 14)
    return (
      <Link to="/app/settings" className="block rounded-[20px] border border-warn/40 bg-warn/10 p-3.5">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <AlertTriangle className="size-4 text-warn" /> @{me.name} {left < 0 ? 'has expired' : `ends in ${left}d`}
        </p>
        <p className="mt-1 flex items-center text-xs text-dim">
          Renew for ${me.priceUsdc} <ChevronRight className="size-3.5" />
        </p>
      </Link>
    )
  if (!steps) return null
  const done = steps.filter((s) => s.done).length
  const next = steps.find((s) => !s.done)
  if (!next) return null
  return (
    <Link to={next.to} className="block rounded-[20px] bg-acid/15 p-3.5 transition-colors hover:bg-acid/25">
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        <ListChecks className="size-4 text-acid-ink" /> {done} of {steps.length} set up
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-panel" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} aria-label="Setup progress">
        <div className="h-full rounded-full bg-acid-ink" style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>
      <p className="mt-2 flex items-center text-xs text-dim">
        Next: {next.title.charAt(0).toLowerCase() + next.title.slice(1)} <ChevronRight className="size-3.5" />
      </p>
    </Link>
  )
}
