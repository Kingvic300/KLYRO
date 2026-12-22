/** The wallet's frame around every /app page: navigation, lock screen, notifications and background checks. */
import { useWithGno } from '../../lib/gnoLite'
import { useEffect, useRef, useState } from 'react'
import { useWithSolana } from '../../lib/solanaWallet'
import { TokenLogo } from '../../components/TokenLogo'
import { NavLink, useLocation, useNavigate, useOutlet } from 'react-router-dom'
import { AnimatePresence, motion, useDragControls } from 'motion/react'
import {
  Banknote,
  PieChart,
  QrCode,
  Gift,
  AtSign,
  Users,
  ChevronRight,
  Lock,
  Menu as MenuIcon,
  Search,
  Settings,
  LifeBuoy,
  ShieldCheck,
  ShoppingCart,
  X,
  LineChart,
  FileText,
} from 'lucide-react'
import { ReceiveIcon, SendIcon } from '../../components/NavIcons'
import { ApprovalHost } from '../../components/Approval'
import { StellarReviewHost } from '../../components/StellarReview'
import { HandoffApprover } from '../../components/HandoffApprover'
import { PhoneConfirmHost } from '../../components/PhoneConfirm'
import { ApprovalInbox } from '../../components/ApprovalInbox'
import { ScanButton } from '../../components/ScanSheet'
import { Assistant } from '../../components/Assistant'
import { CommandPalette, type Command } from '../../components/CommandPalette'
import { WhatsNew, useThemeByTime, useTrackRecent } from '../../components/HomeExtras'
import { OfflineBar } from '../../components/OfflineBar'
import { BalanceEye, Money } from '../../components/Privacy'
import { fmtNgn, useWorth } from '../../lib/worth'
import { Mark } from '../../components/Logo'
import { AnimatedNumber, ThemeToggle, cx, ease } from '../../components/ui'
import { useStellarState } from '../../components/StellarGate'
import { useStarknetState, useWalletBalances } from '../../components/StarknetState'
import { sui } from '../../lib/stellar'
import { fmtUsd } from '../../lib/solana'
import { getState, lock, sessionExpired, setState, useStore } from '../../lib/store'
import { digitToAmount, SHORTCUTS, typing } from '../../lib/shortcuts'
import { toast } from '../../components/Toast'
import LockScreen from './LockScreen'
import CreatePin, { pinAsked } from './CreatePin'
import { hasUnlockPin } from '../../lib/unlockPin'
import { useIncomingAlerts } from '../../lib/incomingAlerts'
import { useRateAlertWatcher } from '../../lib/rateAlerts'
import { usePoolAlertWatcher } from '../../lib/poolAlerts'
import { NotificationBell } from '../../components/NotificationBell'
import { useAppBadge } from '../../lib/appBadge'
import { PENDING_CLAIM } from '../Claim'
import Onboard from './Onboard'
import { Rail } from './Rail'
import { allItems, current, groups, settings, tabs, type NavItem } from './nav'
import { Avatar, haptic } from '../../components/Pro'
import { useMyUsername } from '../../components/Username'

type Item = NavItem
const all = allItems
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const commands: Command[] = [
  ...all.map((n) => ({ id: n.to, label: n.label, group: 'Pages', icon: n.icon, to: n.to })),
  { id: '/app/security/signin', label: 'Sign-in keys and backup', group: 'Pages', icon: ShieldCheck, to: '/app/security/signin', keywords: 'signers passkey email pin backup file' },
  { id: '/app/cash-out', label: 'Cash out', group: 'Pages', icon: Banknote, to: '/app/cash-out', keywords: 'naira bank offramp' },
  { id: '/app/bills', label: 'Bills and airtime', group: 'Pages', icon: Banknote, to: '/app/bills', keywords: 'naira electricity data tv' },
  { id: '/app/requests', label: 'Request money', group: 'Pages', icon: QrCode, to: '/app/requests', keywords: 'payment link invoice' },
  { id: '/app/split', label: 'Split a bill', group: 'Pages', icon: Users, to: '/app/split', keywords: 'share divide dinner group friends request' },
  { id: 'pay-link', label: 'Send money in a link', group: 'Pages', icon: Gift, to: '/app/pay?mode=link', keywords: 'claim gift link whatsapp share first person' },
  { id: 'premium-id', label: 'Premium Klyro IDs', group: 'Pages', icon: AtSign, to: '/app/id?tab=premium', keywords: 'name handle username pay me buy short rare' },
  { id: '/app/statement', label: 'Monthly statement', group: 'Pages', icon: FileText, to: '/app/statement', keywords: 'statement pdf csv bank landlord visa export month download' },
  { id: 'rate-alert', label: 'Rate alerts', group: 'Pages', icon: LineChart, to: '/app/rates', keywords: 'naira dollar exchange rate alert usd ngn' },
  { id: '/app/solana', label: 'Solana tokens', group: 'Pages', icon: PieChart, to: '/app/solana', keywords: 'solana spl memecoin portfolio coingecko phantom' },
  { id: '/app/portfolio', label: 'Tokens', group: 'Pages', icon: PieChart, to: '/app/portfolio', keywords: 'portfolio balances holdings profit allocation charts' },
  { id: '/app/networks', label: 'Networks', group: 'Pages', icon: PieChart, to: '/app/networks', keywords: 'chains ethereum solana sui starknet base health' },
  { id: '/app/spending', label: 'Spending', group: 'Pages', icon: PieChart, to: '/app/spending', keywords: 'where money went budget category tag report print biggest today' },
  { id: '/app/wrapped', label: 'Your year', group: 'Pages', icon: PieChart, to: '/app/wrapped', keywords: 'wrapped year recap summary tax' },
  { id: 'invoice', label: 'Make an invoice', group: 'Actions', icon: QrCode, to: '/app/requests', keywords: 'invoice bill customer business price list' },
  { id: 'group', label: 'Group expenses', group: 'Pages', icon: Users, to: '/app/split', keywords: 'trip flat shared owes settle' },
  { id: 'proof', label: 'Proof of funds letter', group: 'Pages', icon: FileText, to: '/app/statement#proof', keywords: 'visa embassy bank letter balance proof' },
  { id: 'cross-chain-base', label: 'Send USDC to Base', group: 'Actions', icon: PieChart, to: '/app/pay', keywords: 'cross-chain cctp circle bridge base ethereum transfer' },
]

/** Pages that share one sidebar item show these tabs at the top. */
/** `short` is the phone label, so a row of tabs fits a narrow screen. */
const sections: { label: string; to: string; soon?: boolean; short?: string }[][] = [
  [
    { label: 'Send', to: '/app/pay' },
    { label: 'Request', to: '/app/requests' },
    { label: 'Split a bill', to: '/app/split' },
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
    { label: 'Lock and limits', short: 'Limits', to: '/app/security' },
    { label: 'Paying', to: '/app/security/paying' },
    { label: 'Devices and apps', short: 'Devices', to: '/app/security/devices' },
    { label: 'Sign-in and backup', short: 'Sign-in', to: '/app/security/signin' },
    { label: 'Recovery', to: '/app/security/recovery' },
    { label: 'Activity', to: '/app/security/activity' },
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
        <item.icon className="size-5 text-acid-ink" strokeWidth={2} />
        <span className="font-display text-lg font-semibold tracking-tight">{item.label}</span>
        {sub && sub !== item.label && sub !== 'Home' && (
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
  const row = useRef<HTMLDivElement>(null)
  // Bring the current tab into view, so a tab past the edge never hides which page you are on.
  useEffect(() => {
    row.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' })
  }, [pathname])
  if (!set) return null
  // Up to three tabs share the row equally. More than that scroll sideways inside the track, with a fading edge on phones.
  const equal = set.length <= 3
  return (
    <nav aria-label="Sections" ref={row} className={cx('mb-6 isolate flex max-w-full gap-1 overflow-x-auto rounded-full bg-raise p-1 [scrollbar-width:none] sm:w-fit [&::-webkit-scrollbar]:hidden', !equal && '[mask-image:linear-gradient(to_right,black_88%,transparent)] sm:[mask-image:none]')}>
      {set.map((t) => {
        const on = t.to === pathname
        return (
          <NavLink key={t.to} to={t.to} end className={cx('relative flex min-h-10 items-center justify-center rounded-full px-4 text-sm font-medium whitespace-nowrap transition-colors sm:px-5 sm:text-[15px]', equal ? 'min-w-0 flex-1' : 'shrink-0', on ? 'font-semibold text-fg' : 'text-dim hover:text-fg')}>
            {on && <motion.span layoutId="section-tab" aria-hidden className="absolute inset-0 -z-10 rounded-full bg-panel shadow-[var(--k-shadow-1)] ring-1 ring-line" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
            {t.short ? (
              <>
                <span className="sm:hidden">{t.short}</span>
                <span className="hidden sm:inline">{t.label}</span>
              </>
            ) : (
              t.label
            )}
            {t.soon && <span className="ml-1.5 rounded-full bg-ink px-1.5 py-px text-xs font-medium text-faint">Soon</span>}
          </NavLink>
        )
      })}
    </nav>
  )
}


const sectionLabel = 'mb-2.5 px-1 text-[12px] font-semibold text-dim'

/** Phones: everything not in the tab bar. Money as big tiles, Manage as a list, Explore as chips. */
function MenuSheet({ here, onGo, onClose }: { here?: Item; onGo: (to: string) => void; onClose: () => void }) {
  const drag = useDragControls()
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [onClose])
  const [money, manage, explore] = groups
  const moneyItems = money.items.filter((n) => !tabs.some((t) => t.to === n.to))
  const on = (n: Item) => here?.to === n.to
  const rise = (i: number) => ({ initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.025 * i } })
  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-40 scrim lg:hidden" />
      <motion.div
        role="dialog"
        aria-label="Menu"
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 320, damping: 34 }}
        // Dragged by its handle only, so a finger on the content scrolls it (iOS) instead of moving the sheet.
        drag="y"
        dragControls={drag}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.6 }}
        onDragEnd={(_, i) => i.offset.y > 100 && onClose()}
        className="glass glass-thick fixed! inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto overscroll-contain rounded-t-[32px] px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+2rem)] lg:hidden"
      >
        {/* Handle and close stay pinned while the menu scrolls under them. */}
        <div className="sticky -top-3 z-10 -mx-5 -mt-3 bg-panel/90 px-5 pt-3 pb-1">
          <div onPointerDown={(e) => drag.start(e)} className="-mx-5 flex cursor-grab touch-none justify-center pb-1">
            <div className="h-1.5 w-10 rounded-full bg-line-strong" />
          </div>
          <div className="flex justify-end">
            <button onClick={onClose} className="grid size-10 place-items-center rounded-full bg-raise" aria-label="Close">
              <X className="size-[18px]" />
            </button>
          </div>
        </div>

        <p className={sectionLabel}>{money.name}</p>
        <div className="grid grid-cols-2 gap-2.5">
          {moneyItems.map((n, i) => (
            <motion.button
              key={n.to}
              {...rise(i)}
              onClick={() => onGo(n.to)}
              aria-current={on(n) ? 'page' : undefined}
              className={cx(
                'flex h-16 items-center gap-2.5 rounded-[18px] px-3 text-left text-[14px] font-semibold transition-colors',
                on(n) ? 'bg-acid/15 text-acid-ink ring-1 ring-acid/30' : 'bg-raise text-fg active:bg-line',
                // An odd last item (Swap) sits centred under the pair above, at the same width.
                moneyItems.length % 2 === 1 && i === moneyItems.length - 1 && 'col-span-2 w-[calc(50%-5px)] justify-self-center',
              )}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-panel text-fg">
                <n.icon className="size-[18px]" strokeWidth={1.8} />
              </span>
              <span className="truncate">{n.label}</span>
            </motion.button>
          ))}
        </div>

        <p className={cx(sectionLabel, 'mt-6')}>{manage.name}</p>
        <motion.div {...rise(moneyItems.length)} className="divide-y divide-line overflow-hidden rounded-[18px] bg-raise">
          {[...manage.items, settings].map((n) => (
            <button
              key={n.to}
              onClick={() => onGo(n.to)}
              aria-current={on(n) ? 'page' : undefined}
              className={cx('flex h-12 w-full items-center gap-3 px-4 text-left text-[14px] font-medium transition-colors', on(n) ? 'bg-acid/15 text-acid-ink' : 'active:bg-line')}
            >
              <n.icon className="size-[18px] shrink-0" strokeWidth={1.7} />
              <span className="flex-1 truncate">{n.label}</span>
              <ChevronRight className="size-3.5 shrink-0 text-dim" />
            </button>
          ))}
        </motion.div>

        <p className={cx(sectionLabel, 'mt-6')}>{explore.name}</p>
        <div className="flex flex-wrap gap-2">
          {explore.items.map((n, i) => (
            <motion.button
              key={n.to}
              {...rise(moneyItems.length + 1 + i)}
              onClick={() => onGo(n.to)}
              aria-current={on(n) ? 'page' : undefined}
              className={cx('flex h-11 items-center gap-2 rounded-full px-4 text-[15px] transition-colors', on(n) ? 'bg-acid/15 text-acid-ink ring-1 ring-acid/30' : 'bg-raise active:bg-line')}
            >
              <n.icon className="size-[18px]" strokeWidth={1.7} />
              {n.label}
              {n.soon && <span className="text-xs text-faint">Soon</span>}
            </motion.button>
          ))}
        </div>

        <button onClick={lock} className="mt-10 flex h-14 w-full items-center justify-center gap-2 rounded-full border border-line-strong text-[15px] font-medium">
          <Lock className="size-[18px]" /> Lock wallet
        </button>
      </motion.div>
    </>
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

/** The networks this wallet can be paid on, for links into Receive. */
function useReceiveNets() {
  const sn = useStarknetState().state
  const [suiOn, setSuiOn] = useState(false)
  useEffect(() => {
    sui.config().then((c) => setSuiOn(c.enabled), () => {})
  }, [])
  return [{ id: 'stellar', label: 'Stellar' }, ...(sn ? [{ id: 'starknet', label: 'Starknet' }] : []), ...(suiOn ? [{ id: 'sui', label: 'Sui' }] : [])]
}

function AccountMenu() {
  const account = useStore((s) => s.account)!
  const { address: stellarAddress } = useStellarState()
  // Every chain added up, the same total Home shows.
  const worth = useWorth(useWithGno(useWithSolana(useWalletBalances().balances)))
  const nets = useReceiveNets()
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
          <span className="block max-w-32 truncate text-xs text-dim">{me?.name ? `${me.name}@klyro` : 'Get your Klyro ID'}</span>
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
              className="theme-dark glass glass-thick absolute! top-12 right-0 z-50 w-[300px] rounded-[24px] p-4 text-fg"
            >
              {/* Who */}
              <div className="flex items-center gap-3">
                <Avatar seed={stellarAddress ?? account.passkey.label} name={account.passkey.label} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{account.passkey.label}</span>
                  <span className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-dim">
                    <span className="size-1.5 rounded-full bg-mint" /> Klyro wallet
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
                          <TokenLogo symbol={r.symbol} className="size-4" />
                          <Money dots="••••">{r.amount.toLocaleString(undefined, { maximumFractionDigits: r.symbol === 'USDC' ? 2 : 4 })}</Money> {r.symbol}
                        </span>
                      ))}
                  </div>
                )}
              </div>

              {/* Where money comes in: one row per network, each opening its own address on Receive. */}
              {stellarAddress && (
                <div className="mt-2 rounded-2xl border border-line px-3.5 py-2.5">
                  <span className="block text-xs text-faint">Receive on</span>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {nets.map((n) => (
                      <button key={n.id} onClick={() => nav(`/app/receive?from=wallet&net=${n.id}`)} className="rounded-full bg-raise px-2.5 py-1 text-xs font-medium text-dim hover:text-fg">
                        {n.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {!stellarAddress && <p className="mt-2 text-xs text-dim">Setting up your wallet…</p>}

              {/* Shortcuts */}
              <div className="mt-4 grid grid-cols-4 gap-1">
                {[
                  { to: '/app/pay', icon: SendIcon, label: 'Send', primary: true },
                  { to: '/app/requests', icon: ReceiveIcon, label: 'Request' },
                  { to: '/app/receive', icon: Banknote, label: 'Receive' },
                  { to: '/app/bills', icon: ShoppingCart, label: 'Bills' },
                ].map((q, i) => (
                  <motion.button
                    key={q.to}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.05 + i * 0.04 }}
                    onClick={() => nav(q.to)}
                    className="group flex flex-col items-center gap-1.5 rounded-xl py-2 text-xs font-medium text-dim hover:text-fg"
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
                  { icon: LifeBuoy, label: 'Support', onClick: () => nav('/app/support') },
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

/** A new page fades in briefly (0.15s) as its sections rise; there is no exit to wait for. */
const pageIn = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: 0.15, staggerChildren: 0.06, delayChildren: 0.02 } },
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
  // A new wallet's "Create your PIN" step: shown again until it is set or skipped.
  const [, pinStep] = useState(0)
  useEffect(() => {
    const f = () => pinStep((x) => x + 1)
    window.addEventListener('klyro:pin-asked', f)
    return () => window.removeEventListener('klyro:pin-asked', f)
  }, [])
  const { pathname } = useLocation()
  useTrackRecent()
  useThemeByTime()
  const outlet = useOutlet()
  const nav = useNavigate()
  // A page you open starts at its top, not where the last page was scrolled to.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [pathname])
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
      digitToAmount(e)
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
  usePoolAlertWatcher(!!account && !locked)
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
  if (account.passkey.kind !== 'browser' && pinAsked(account.passkey.credentialId) && !hasUnlockPin(account.passkey.credentialId)) return <CreatePin credentialId={account.passkey.credentialId} />

  const here = current(pathname)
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
            // Desktop: the strip around the floating bar is the page colour, so text never shows above or beside it.
            'lg:bg-ink lg:pb-2',
            // Phones: a full-width bar that turns to frosted glass once the page scrolls under it.
            'max-lg:border-b max-lg:pt-[env(safe-area-inset-top)]',
            scrolled ? 'glass-m max-lg:border-line' : 'max-lg:border-transparent',
          )}
        >
          <header className="flex h-14 items-center gap-3 px-4 sm:px-5 glass-d lg:h-16 lg:rounded-[20px] lg:pr-2 lg:pl-4">
            <span className="min-w-0 flex-1 lg:flex-1">
              <PageTitle item={here} pathname={pathname} scrolled={scrolled} />
            </span>
            <button
              onClick={() => setPalette(true)}
              className="group mx-auto hidden h-10 w-full max-w-sm items-center gap-2.5 rounded-full border border-line bg-ink/60 px-4 text-sm text-faint transition-colors hover:border-line-strong hover:text-dim md:flex"
            >
              <Search className="size-4" />
              <span className="flex-1 text-left">Search pages and actions</span>
              <kbd className="rounded-md border border-line bg-panel px-1.5 py-0.5 font-mono text-xs">{isMac ? '⌘' : 'Ctrl'} K</kbd>
            </button>
            <div className="ml-auto flex shrink-0 items-center gap-1 lg:flex-1 lg:justify-end lg:gap-1.5">
              {/* Phones: the round buttons sit together in one glass capsule. */}
              <span className="glass-m flex items-center max-lg:rounded-full max-lg:p-0.5">
                <button onClick={() => setPalette(true)} className="grid size-9 place-items-center rounded-full text-fg/80 hover:bg-raise md:hidden" aria-label="Search">
                  <Search className="size-[18px]" />
                </button>
                {/* Scanning needs a phone camera: hidden on laptops and desktops (mouse or trackpad). */}
                <ScanButton className="grid size-9 place-items-center rounded-full text-fg/80 hover:bg-raise hover:text-fg pointer-fine:hidden lg:size-10 lg:text-dim" />
                <ThemeToggle className="text-fg/80 lg:hidden" />
                <span className="lg:hidden">
                  <NotificationBell />
                </span>
              </span>
              <span className="mx-1 hidden h-6 w-px bg-line lg:block" />
              <span className="hidden lg:block">
                <ThemeToggle className="lg:size-10" />
              </span>
              <span className="hidden lg:block">
                <NotificationBell />
              </span>
              <AccountMenu />
            </div>
          </header>
        </div>
        {/* Phones: room at the foot for the dock and the help button above it. */}
        <main className="w-full px-5 pt-4 pb-[calc(env(safe-area-inset-bottom)+10rem)] sm:px-8 lg:pb-10 2xl:px-16">
          {/* The new page shows at once and fades in. No exit: waiting for the old page to leave could
              stall, which left the old page on screen under the new address. */}
          <motion.div key={pathname} variants={pageIn} initial="hidden" animate="show">
            <SectionTabs pathname={pathname} />
            {outlet}
          </motion.div>
        </main>
      </div>

      {/* Phones: a floating glass dock of four tabs. The page you are on sits in a tinted pane; Menu opens everything else. */}
      <nav aria-label="Main" className="pointer-events-none fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+12px)] z-30 lg:hidden">
        <div className="pointer-events-auto glass glass-thick mx-auto grid h-16 max-w-sm grid-cols-4 items-center rounded-full p-1.5 [--k-glass-blur:20px]">
          {tabs.map((n) => {
            const active = here?.to === n.to
            return (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                onClick={() => haptic()}
                aria-current={active ? 'page' : undefined}
                className={cx('relative flex h-full flex-col items-center justify-center gap-0.5 rounded-full text-[11px] font-medium transition-[color,transform] duration-150 motion-safe:active:scale-95 hover:text-fg focus-visible:outline-offset-[-2px]', active ? 'font-semibold text-acid-ink' : 'text-dim')}
              >
                {active && <motion.span layoutId="tab-active" aria-hidden className="absolute inset-0.5 rounded-full bg-acid/15 shadow-[inset_0_1px_0_rgb(255_255_255/0.55),inset_0_0_0_1px_color-mix(in_oklab,var(--k-accent)_32%,transparent)]" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
                <n.icon className="relative size-[22px]" strokeWidth={active ? 2 : 1.75} />
                <span className="relative">{n.label}</span>
              </NavLink>
            )
          })}
          {(() => {
            const onMenu = more || (!!here && !tabs.some((t) => t.to === here.to))
            return (
              <button
                onClick={() => (haptic(), setMore(true))}
                aria-label="Menu"
                aria-expanded={more}
                className={cx('relative flex h-full flex-col items-center justify-center gap-0.5 rounded-full text-[11px] font-medium transition-[color,transform] duration-150 motion-safe:active:scale-95 hover:text-fg focus-visible:outline-offset-[-2px]', onMenu ? 'font-semibold text-acid-ink' : 'text-dim')}
              >
                {onMenu && <motion.span layoutId="tab-active" aria-hidden className="absolute inset-0.5 rounded-full bg-acid/15 shadow-[inset_0_1px_0_rgb(255_255_255/0.55),inset_0_0_0_1px_color-mix(in_oklab,var(--k-accent)_32%,transparent)]" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
                <MenuIcon className="relative size-[22px]" strokeWidth={onMenu ? 2 : 1.75} />
                <span className="relative">Menu</span>
              </button>
            )
          })()}
        </div>
      </nav>

      <AnimatePresence>
        {more && <MenuSheet here={here} onGo={(to) => nav(to)} onClose={() => setMore(false)} />}
      </AnimatePresence>
      <WhatsNew />
      <CommandPalette open={palette} help={help} onClose={() => (setPalette(false), setHelp(false))} pages={commands} />
      <ApprovalHost />
      <StellarReviewHost />
      <HandoffApprover />
      <PhoneConfirmHost />
      <Assistant />
      <ApprovalInbox />
    </div>
  )
}
