import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { BookOpen, LayoutDashboard, ShieldCheck, Send, Wallet } from 'lucide-react'
import { Logo } from '../../components/Logo'
import { ThemeToggle, cx } from '../../components/ui'

const NAV = [
  { to: '/console', label: 'Console', icon: LayoutDashboard },
  { to: '/developers/apply', label: 'Request access', icon: Send },
  { to: '/developers', label: 'Docs', icon: BookOpen, end: true },
  { to: '/admin/developers', label: 'Staff review', icon: ShieldCheck },
]

/** The developer area's own frame, separate from the wallet: a sidebar on desktop, a top bar on phones. Full width. */
export function DevShell({ children }: { children: ReactNode; wide?: boolean }) {
  const link = ({ isActive }: { isActive: boolean }) =>
    cx('flex h-10 items-center gap-3 rounded-xl px-3 text-sm transition-colors', isActive ? 'bg-raise font-semibold text-fg' : 'text-dim hover:bg-raise/60 hover:text-fg')
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-panel px-4 py-5 lg:flex">
        <div className="flex items-center gap-2 px-2">
          <Logo to="/console" />
          <span className="rounded-full bg-raise px-2 py-0.5 text-[11px] font-medium text-dim">Developers</span>
        </div>
        <nav className="mt-8 space-y-1">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={link}>
              <n.icon className="size-4" /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-4">
          <NavLink to="/app" className="flex h-10 items-center gap-3 rounded-xl px-3 text-sm text-dim hover:bg-raise/60 hover:text-fg">
            <Wallet className="size-4" /> Your wallet
          </NavLink>
          <ThemeToggle />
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
