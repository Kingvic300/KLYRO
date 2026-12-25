import { useWithGno } from '../../lib/gnoLite'
import { Link, NavLink } from 'react-router-dom'
import { useWithSolana } from '../../lib/solanaWallet'
import { motion } from 'motion/react'
import { AlertTriangle, Check, ChevronRight, Copy, ListChecks, Lock, PanelLeftClose, PanelLeftOpen, QrCode } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { current, groups, settings, tabs, type NavItem } from './nav'
import { Logo, Mark } from '../../components/Logo'
import { BalanceEye, Money } from '../../components/Privacy'
import { useSetupSteps } from '../../components/SetupChecklist'
import { Avatar } from '../../components/Pro'
import { useWalletBalances } from '../../components/StarknetState'
import { daysLeft, useMyUsername } from '../../components/Username'
import { AnimatedNumber, cx } from '../../components/ui'
import { payLink } from '../../lib/payees'
import { fmtUsd } from '../../lib/solana'
import { lock, useStore } from '../../lib/store'
import { fmtNgn, useWorth } from '../../lib/worth'

const sectionLabel = 'px-1 pb-1.5 text-xs font-semibold text-dim'
const spring = { type: 'spring', stiffness: 460, damping: 36 } as const

/**
 * Desktop sidebar, in the same language as the phone menu: Home, Pay and History on top (the current page filled),
 * Money as tiles, Manage as one list, Explore as chips, and Lock wallet at the foot.
 * Collapsed, every item is one round icon button.
 */
export function Rail({ collapsed, onToggle, pathname }: { collapsed: boolean; onToggle: () => void; pathname: string }) {
  const here = current(pathname)
  const on = (n: NavItem) => here?.to === n.to
  const [money, manage, explore] = groups
  const moneyItems = money.items.filter((n) => !tabs.some((t) => t.to === n.to))
  const manageItems = [...manage.items, settings]

  // The prompt card shows only when it fits: on a short screen it hides instead of making the sidebar scroll.
  const navRef = useRef<HTMLElement>(null)
  const lastRef = useRef<HTMLDivElement>(null)
  const promptRef = useRef<HTMLDivElement>(null)
  const lockRef = useRef<HTMLDivElement>(null)
  const [fits, setFits] = useState(true)
  useLayoutEffect(() => {
    const nav = navRef.current
    const last = lastRef.current
    const prompt = promptRef.current
    const lockBtn = lockRef.current
    if (!nav || !last || !prompt || !lockBtn) return
    // Where the menu ends, plus the dock at its smallest (no QR) and Lock wallet, against the room there is.
    const check = () => {
      const qr = prompt.querySelector<HTMLElement>('[data-qr-area]')
      // scrollHeight, not offsetHeight: the box shrinks when the sidebar is short, the content does not.
      const min = prompt.scrollHeight - (qr?.offsetHeight ?? 0)
      setFits(last.offsetTop + last.offsetHeight + min + lockBtn.offsetHeight + 8 <= nav.clientHeight)
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(nav)
    ro.observe(prompt)
    return () => ro.disconnect()
  }, [collapsed])

  /** Top three: rounded pills. The page you are on is filled; the fill slides to it. */
  const tab = (n: NavItem) => {
    const active = on(n)
    return (
      <NavLink
        key={n.to}
        to={n.to}
        end={n.end}
        title={collapsed ? n.label : undefined}
        aria-current={active ? 'page' : undefined}
        className={cx(
          'relative flex h-9 items-center gap-3 rounded-full text-[14px] transition-colors',
          collapsed ? 'mx-auto w-10 justify-center' : 'px-4',
          active ? 'font-semibold text-on-acid' : 'font-medium text-dim hover:bg-raise hover:text-fg',
        )}
      >
        {active && <motion.span layoutId="rail-active" className="absolute inset-0 rounded-full bg-acid" transition={spring} />}
        <n.icon className="relative size-[18px] shrink-0" strokeWidth={active ? 2.1 : 1.7} />
        {!collapsed && <span className="relative truncate">{n.label}</span>}
      </NavLink>
    )
  }

  /** Collapsed rail: one round icon per page, the current one tinted. */
  const icon = (n: NavItem) => (
    <NavLink
      key={n.to}
      to={n.to}
      title={n.label}
      aria-label={n.label}
      aria-current={on(n) ? 'page' : undefined}
      className={cx('relative mx-auto grid size-10 place-items-center rounded-full transition-colors', on(n) ? 'text-on-acid' : 'text-dim hover:bg-raise hover:text-fg')}
    >
      {on(n) && <motion.span layoutId="rail-active" className="absolute inset-0 rounded-full bg-acid" transition={spring} />}
      <n.icon className="relative size-[18px]" strokeWidth={on(n) ? 2.1 : 1.7} />
    </NavLink>
  )

  return (
    <motion.aside animate={{ width: collapsed ? 84 : 272 }} transition={{ type: 'spring', stiffness: 320, damping: 34 }} className="sticky top-0 hidden h-dvh shrink-0 border-r border-line bg-panel lg:block">
      <div className="flex h-full flex-col overflow-hidden">
        <div className={cx('flex h-14 shrink-0 items-center px-4', collapsed ? 'justify-center' : 'justify-between')}>
          {collapsed ? <Mark /> : <Logo to="/app" />}
          <button onClick={onToggle} className={cx('grid size-9 place-items-center rounded-full text-faint hover:bg-raise hover:text-fg', collapsed && 'hidden')} aria-label="Collapse sidebar">
            <PanelLeftClose className="size-4" />
          </button>
        </div>

        <div className="px-3">
          <AccountCard collapsed={collapsed} />
        </div>

        <nav ref={navRef} aria-label="Main" className="relative mt-3 flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-2 [scrollbar-width:none] [&>*]:shrink-0">
          <div className={cx('space-y-0.5', collapsed && 'space-y-2')}>{tabs.map(tab)}</div>

          {collapsed ? (
            [moneyItems, manageItems, explore.items].map((items, i) => (
              <div key={i} className="mt-3">
                <div className="mx-auto mb-2 h-px w-6 bg-line" />
                <div className="space-y-1">{items.map(icon)}</div>
              </div>
            ))
          ) : (
            <>
              <p className={cx(sectionLabel, 'mt-3.5')}>{money.name}</p>
              <div className="grid grid-cols-2 gap-2">
                {moneyItems.map((n, i) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    aria-current={on(n) ? 'page' : undefined}
                    className={cx(
                      'flex h-10 min-w-0 items-center gap-2 rounded-[14px] px-1.5 text-[13px] font-semibold transition-colors',
                      // An odd last item (Swap) takes the full row, so nothing sits alone half-width.
                      moneyItems.length % 2 === 1 && i === moneyItems.length - 1 && 'col-span-2 justify-center',
                      on(n) ? 'bg-acid text-on-acid' : 'bg-raise text-fg hover:bg-line',
                    )}
                  >
                    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-panel text-fg">
                      <n.icon className="size-[14px]" strokeWidth={1.8} />
                    </span>
                    <span className="truncate">{n.label}</span>
                    {n.soon && <span className="shrink-0 text-xs font-normal opacity-70">Soon</span>}
                  </NavLink>
                ))}
              </div>

              <p className={cx(sectionLabel, 'mt-3.5')}>{manage.name}</p>
              <div className="divide-y divide-line overflow-hidden rounded-[14px] bg-raise">
                {manageItems.map((n) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    aria-current={on(n) ? 'page' : undefined}
                    className={cx('flex h-9 items-center gap-2.5 px-3 text-[13px] font-medium transition-colors', on(n) ? 'bg-acid/15 font-semibold text-acid-ink' : 'hover:bg-line/60')}
                  >
                    <n.icon className="size-4 shrink-0" strokeWidth={on(n) ? 2.1 : 1.7} />
                    <span className="flex-1 truncate">{n.label}</span>
                    <ChevronRight className="size-3.5 shrink-0 text-dim" />
                  </NavLink>
                ))}
              </div>

              <p className={cx(sectionLabel, 'mt-3.5')}>{explore.name}</p>
              <div ref={lastRef} className="grid grid-cols-2 gap-1.5">
                {explore.items.map((n, i) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    aria-current={on(n) ? 'page' : undefined}
                    className={cx(
                      'flex h-9 min-w-0 items-center gap-1.5 rounded-[12px] px-2.5 text-[12.5px] transition-colors',
                      explore.items.length % 2 === 1 && i === explore.items.length - 1 && 'col-span-2',
                      on(n) ? 'bg-acid font-semibold text-on-acid' : 'bg-raise hover:bg-line',
                    )}
                  >
                    <n.icon className="size-3.5 shrink-0" strokeWidth={1.7} />
                    <span className="truncate">{n.label}</span>
                  </NavLink>
                ))}
              </div>

              {/* The dock takes the rest of the height: the Get paid card grows into it and shows a QR when there is room. */}
              <div ref={promptRef} className={cx('flex min-h-0 flex-1 flex-col pt-4', !fits && 'invisible absolute inset-x-3 top-0')} aria-hidden={!fits || undefined}>
                <RailPrompt />
              </div>

              <div ref={lockRef} className="shrink-0 pt-3">
                <button
                  onClick={lock}
                  aria-label="Lock wallet"
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-full border border-line-strong text-sm font-medium transition-colors hover:bg-raise"
                >
                  <Lock className="size-4" strokeWidth={1.8} />
                  Lock wallet
                </button>
              </div>
            </>
          )}
        </nav>

        {collapsed && (
          <div className="flex shrink-0 flex-col items-center gap-2 px-3 pt-1 pb-3">
            <button onClick={onToggle} className="grid size-10 place-items-center rounded-full text-faint hover:bg-raise hover:text-fg" aria-label="Expand sidebar">
              <PanelLeftOpen className="size-4" />
            </button>
            <button onClick={lock} aria-label="Lock wallet" title="Lock wallet" className="grid size-10 place-items-center rounded-full border border-line-strong transition-colors hover:bg-raise">
              <Lock className="size-4" strokeWidth={1.8} />
            </button>
          </div>
        )}
      </div>
    </motion.aside>
  )
}

/** Who this wallet is and what it holds, in naira. Opens Settings (profile, username, phone). */
function AccountCard({ collapsed }: { collapsed: boolean }) {
  const account = useStore((s) => s.account)!
  // Every chain added up, the same total Home shows.
  const worth = useWorth(useWithGno(useWithSolana(useWalletBalances().balances)))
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
    <div className="flex items-center gap-2.5 rounded-xl border border-line p-2">
      <Link to="/app/settings" className="flex min-w-0 flex-1 items-center gap-2.5" title={me?.name ? `@${me.name}` : 'Settings'}>
        <Avatar seed={address ?? account.passkey.label} name={account.passkey.label} size={30} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-semibold">{account.passkey.label}</span>
          <span className="block truncate font-display text-[13px] text-dim tabular-nums">
            <Money dots="₦••••••">{bal}</Money>
          </span>
        </span>
      </Link>
      <BalanceEye className="size-8 shrink-0" />
    </div>
  )
}

/** The foot of the menu: one thing that needs doing, if any (an expiring username first, then setup), above Get paid. */
function RailPrompt() {
  const [me] = useMyUsername()
  return (
    <>
      <Notice />
      <div className="flex min-h-0 flex-1 flex-col">
        <GetPaid name={me?.name} />
      </div>
    </>
  )
}

function Notice() {
  const [me] = useMyUsername()
  let steps = useSetupSteps()
  const left = me?.name ? daysLeft(me) : null
  if (me?.name && left !== null && left <= 14)
    return (
      <Link to="/app/id" className="mb-2 block shrink-0 rounded-[16px] border border-warn/40 bg-warn/10 p-3">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <AlertTriangle className="size-4 text-warn" /> {me.name}@klyro {left < 0 ? 'has expired' : `ends in ${left}d`}
        </p>
        <p className="mt-1 flex items-center text-xs text-dim">
          Renew for ${me.priceUsdc} <ChevronRight className="size-3.5" />
        </p>
      </Link>
    )
  if (!steps) return null
  // Guardians are only recommended: they never hold setup open.
  steps = steps.filter((s) => !s.optional)
  const done = steps.filter((s) => s.done).length
  const next = steps.find((s) => !s.done)
  if (!next) return null
  return (
    <Link to={next.to} className="mb-2 block shrink-0 rounded-[16px] bg-acid/15 p-3 transition-colors hover:bg-acid/25">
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

/**
 * With nothing to set up: the @name (or Klyro link) any Klyro wallet pays, a link to copy, and Receive
 * for other wallets and exchanges, one address per network. No chain address here: there is one per chain.
 */
function GetPaid({ name }: { name?: string | null }) {
  const address = useStore((s) => s.stellar?.address)
  const [copied, setCopied] = useState(false)
  const url = address ? `${location.origin}${payLink({ to: name ? `${name}@klyro` : address })}` : null

  // A QR of the pay link, as big as the free height allows; hidden when there is too little room to scan.
  const [svg, setSvg] = useState<string | null>(null)
  useEffect(() => {
    if (!url) return
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111114', light: '#ffffff' } }).then(setSvg, () => setSvg(null))
  }, [url])
  const areaRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = areaRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [address])

  if (!url) return null
  const copy = async () => {
    await navigator.clipboard.writeText(url).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }
  // The QR gets the room first; the caption under it shows only when there is height to spare.
  const caption = box.h >= 64 + 22
  const qr = Math.floor(Math.min(184, box.w, caption ? box.h - 22 : box.h - 4))
  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-[16px] bg-raise p-3">
      <p className="text-xs text-dim">Get paid</p>
      <p className="mt-0.5 truncate font-display text-base font-semibold">{name ? `${name}@klyro` : 'Your Klyro link'}</p>
      <div ref={areaRef} data-qr-area className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 overflow-hidden">
        {svg && qr >= 56 ? (
          <>
            <div role="img" aria-label="QR code of your pay link" className="rounded-xl bg-white p-1.5" style={{ width: qr, height: qr }}>
              <div className="size-full [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: svg }} />
            </div>
            {caption && <p className="text-xs text-dim">Scan with any phone camera to pay</p>}
          </>
        ) : null /* Too little height for a scannable code: the copy button below is enough. */}
      </div>
      <div className="mt-2 flex shrink-0 gap-1.5">
        <button onClick={copy} className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full bg-panel text-[13px] font-medium transition-colors hover:bg-line">
          {copied ? <Check className="size-4 text-mint" /> : <Copy className="size-4" strokeWidth={1.8} />}
          {copied ? 'Copied' : 'Copy pay link'}
        </button>
        <Link to="/app/receive" title="Addresses for every network" aria-label="Receive" className="grid size-8 place-items-center rounded-full bg-panel transition-colors hover:bg-line">
          <QrCode className="size-4" strokeWidth={1.8} />
        </Link>
      </div>
    </div>
  )
}
