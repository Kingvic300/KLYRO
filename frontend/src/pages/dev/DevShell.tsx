/** The console's own frame once you are in: your apps in a sidebar on desktop, a top bar on phones. Full width. */
import { useEffect, useState, type ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { ArrowUpRight, BookOpen, CircleDollarSign, FileText, LayoutDashboard, List, Lock, Plus, Wallet } from 'lucide-react'
import { Logo } from '../../components/Logo'
import { CopyText, ThemeToggle, cx } from '../../components/ui'
import { lock } from '../../lib/store'
import type { DevApp } from '../../lib/stellar'
import { API_BASE, AppTile } from './parts'

const NAV = [
  { to: '/console', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/console/balance', label: 'Balance', icon: CircleDollarSign },
]
const READ = [
  { href: '/docs', label: 'Docs', icon: BookOpen },
  { href: '/docs/api', label: 'API reference', icon: List },
  { href: '/llms.txt', label: 'llms.txt for AI', icon: FileText },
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
  up: { dot: 'bg-mint', text: 'The API is up' },
  down: { dot: 'bg-bad', text: 'The API is not responding' },
  unknown: { dot: 'bg-faint', text: "Couldn't check the API" },
}

const row = 'flex min-h-10 items-center gap-3 rounded-xl px-3 text-[15px] transition-colors'
const link = ({ isActive }: { isActive: boolean }) => cx(row, isActive ? 'bg-raise font-semibold text-fg' : 'text-dim hover:bg-raise/60 hover:text-fg')

export function DevShell({ company, apps, children }: { company: string | null; apps?: DevApp[]; children: ReactNode }) {
  const api = STATUS[useApiStatus()]
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[17rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col gap-8 overflow-y-auto border-r border-line bg-panel px-4 py-5 lg:flex">
        <div className="px-3">
          <Logo to="/console" />
          <p className="mt-1.5 truncate text-sm text-dim">{company ?? 'Developer console'}</p>
        </div>
        <nav aria-label="Console" className="space-y-1">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={link}>
              <n.icon className="size-[18px]" /> {n.label}
            </NavLink>
          ))}
        </nav>
        <nav aria-label="Apps">
          <p className="mb-2 px-3 text-sm font-semibold">Apps</p>
          <div className="space-y-1">
            {apps?.map((a) => (
              <NavLink key={a.id} to={`/console/apps/${a.id}`} className={link}>
                <AppTile name={a.name} className="size-6 rounded-lg text-xs" /> <span className="truncate">{a.name}</span>
              </NavLink>
            ))}
            <NavLink to="/console/apps/new" className={link}>
              <span className="grid size-6 place-items-center rounded-lg border border-line-strong"><Plus className="size-3.5" /></span> New app
            </NavLink>
          </div>
        </nav>
        <nav aria-label="Reading">
          <p className="mb-2 px-3 text-sm font-semibold">Read</p>
          <div className="space-y-1">
            {READ.map((r) => (
              <a key={r.href} href={r.href} target="_blank" rel="noreferrer" className={cx(row, 'text-dim hover:bg-raise/60 hover:text-fg')}>
                <r.icon className="size-[18px]" /> <span className="flex-1">{r.label}</span> <ArrowUpRight className="size-3.5 text-faint" />
              </a>
            ))}
          </div>
        </nav>
        <div className="mt-auto space-y-3">
          <div className="px-3">
            <p className="flex items-center gap-2 text-sm"><span aria-hidden className={cx('size-2 rounded-full', api.dot)} /> {api.text}</p>
            <CopyText value={API_BASE} display={API_BASE.replace('https://', '')} className="mt-1 max-w-full text-xs text-dim" />
          </div>
          <div className="flex items-center border-t border-line pt-3">
            <NavLink to="/app" className={cx(row, 'flex-1 text-dim hover:bg-raise/60 hover:text-fg')}><Wallet className="size-[18px]" /> Your wallet</NavLink>
            <button type="button" onClick={() => lock()} title="Lock" aria-label="Lock the console" className="grid size-10 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg"><Lock className="size-[17px]" /></button>
            <ThemeToggle />
          </div>
        </div>
      </aside>

      <header className="sticky top-0 z-20 border-b border-line bg-panel lg:hidden">
        <div className="flex h-14 items-center gap-1 px-5">
          <Logo to="/console" />
          <span className="ml-2 min-w-0 truncate text-sm text-dim">{company ?? 'Console'}</span>
          <div className="ml-auto flex shrink-0">
            <button type="button" onClick={() => lock()} aria-label="Lock the console" className="grid size-10 place-items-center rounded-full text-dim"><Lock className="size-[17px]" /></button>
            <ThemeToggle className="size-10" />
          </div>
        </div>
        <nav aria-label="Console" className="flex gap-6 px-5">
          {[...NAV, { to: '/docs', label: 'Docs', end: true }, { to: '/app', label: 'Wallet', end: true }].map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx('flex h-11 items-center border-b-[3px] text-[15px] font-medium', isActive ? 'border-acid text-fg' : 'border-transparent text-dim')}>{n.label}</NavLink>
          ))}
        </nav>
      </header>

      <main data-no-motion className="min-w-0 px-5 py-8 sm:px-8 lg:px-10 lg:py-10 2xl:px-14">{children}</main>
    </div>
  )
}
