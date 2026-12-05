import { useEffect, useState, type ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { ArrowUpRight, BookOpen, Bot, FileText, LayoutDashboard, Send, Wallet } from 'lucide-react'
import { Logo } from '../../components/Logo'
import { CopyText, ThemeToggle, cx } from '../../components/ui'
import { API_BASE } from './Billing'

const NAV = [
  { to: '/console', label: 'Console', icon: LayoutDashboard },
  { to: '/developers', label: 'Docs', icon: BookOpen, end: true },
  { to: '/developers/apply', label: 'Request access', icon: Send },
]
const RESOURCES = [
  { href: 'https://github.com/Kingvic300/KLYRO/blob/main/docs/CONNECT_NAIRA.md', label: 'Naira guide', icon: FileText },
  { href: '/llms.txt', label: 'llms.txt', icon: Bot },
]

type ApiStatus = 'checking' | 'up' | 'down' | 'unknown'
/** Asks the API's /health once. A request that never got an answer (offline, blocked) is 'unknown', not 'down'. */
function useApiStatus() {
  const [st, setSt] = useState<ApiStatus>('checking')
  useEffect(() => {
    fetch(new URL('/health', API_BASE), { signal: AbortSignal.timeout(20_000) }).then(
      (r) => setSt(r.ok ? 'up' : 'down'),
      () => setSt('unknown'),
    )
  }, [])
  return st
}
const STATUS: Record<ApiStatus, { dot: string; text: string }> = {
  checking: { dot: 'bg-faint', text: 'Checking the API…' },
  up: { dot: 'bg-mint', text: 'API up · Stellar mainnet' },
  down: { dot: 'bg-bad', text: 'API not responding' },
  unknown: { dot: 'bg-faint', text: "Couldn't check the API" },
}

/** The developer area's own frame, separate from the wallet: a sidebar on desktop, a top bar on phones. Full width. */
export function DevShell({ children }: { children: ReactNode; wide?: boolean }) {
  const link = ({ isActive }: { isActive: boolean }) =>
    cx(
      'relative flex h-10 items-center gap-3 rounded-xl px-3 text-sm transition-colors',
      isActive ? 'bg-raise font-semibold text-fg before:absolute before:inset-y-2.5 before:-left-4 before:w-1 before:rounded-r-full before:bg-acid' : 'text-dim hover:bg-raise/60 hover:text-fg',
    )
  const api = STATUS[useApiStatus()]
  const up = api === STATUS.up
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-panel px-4 py-5 lg:flex">
        <div className="flex items-center gap-2 px-2">
          <Logo to="/console" />
          <span className="rounded-full bg-raise px-2 py-0.5 text-[11px] font-medium text-dim">Developers</span>
        </div>

        <nav className="mt-8 space-y-1" aria-label="Developer">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={link}>
              <n.icon className="size-4" /> {n.label}
            </NavLink>
          ))}
        </nav>

        <p className="micro mt-8 px-3">Resources</p>
        <ul className="mt-2 space-y-1">
          {RESOURCES.map((r) => (
            <li key={r.href}>
              <a href={r.href} target={r.href.startsWith('http') ? '_blank' : undefined} rel="noreferrer" className="group flex h-10 items-center gap-3 rounded-xl px-3 text-sm text-dim transition-colors hover:bg-raise/60 hover:text-fg">
                <r.icon className="size-4" /> <span className="flex-1">{r.label}</span>
                <ArrowUpRight className="size-3.5 opacity-0 transition-opacity group-hover:opacity-60" />
              </a>
            </li>
          ))}
        </ul>

        <div className="mt-auto space-y-3">
          <div className="space-y-2 rounded-2xl bg-raise p-3.5">
            <p className="flex items-center gap-2 text-xs font-medium">
              <span className="relative flex size-2">
                {up && <span className="absolute inset-0 animate-ping rounded-full bg-mint/60" />}
                <span className={cx('relative size-2 rounded-full', api.dot)} />
              </span>
              {api.text}
            </p>
            <CopyText value={API_BASE} display={API_BASE.replace('https://', '')} className="max-w-full text-[11px] text-dim" />
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
            <NavLink to="/app" className="flex h-10 items-center gap-3 rounded-xl px-3 text-sm text-dim hover:bg-raise/60 hover:text-fg">
              <Wallet className="size-4" /> Your wallet
            </NavLink>
            <ThemeToggle />
          </div>
        </div>
      </aside>

      {/* Phone top bar */}
      <header className="sticky top-0 z-20 border-b border-line bg-panel/90 backdrop-blur lg:hidden">
        <div className="flex h-14 items-center gap-2 px-4">
          <Logo to="/console" />
          <span className="rounded-full bg-raise px-2 py-0.5 text-[11px] font-medium text-dim">Developers</span>
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-2">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx('shrink-0 rounded-full px-3 py-1.5 text-sm', isActive ? 'bg-fg text-ink' : 'text-dim')}>
              {n.label}
            </NavLink>
          ))}
        </nav>
      </header>

      <main className="min-w-0 px-5 py-8 sm:px-8 lg:px-12 lg:py-10">{children}</main>
    </div>
  )
}
