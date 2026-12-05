import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { Banknote, Code2, Gauge, LogOut, Menu, Moon, Server, Sun, Users, Wallet, X, Clock, ShieldCheck } from 'lucide-react'
import { api, setSession } from '../lib/api'
import { useAdmin } from '../lib/context'
import { cx } from '../components/ui'

const GROUP_ICON: Record<string, typeof Users> = { People: Users, Money: Wallet, Naira: Banknote, Developers: Code2, System: Server, 'Solana (earlier)': Clock }

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : ''
    localStorage.setItem('klyro.admin.theme', dark ? 'dark' : 'light')
  }, [dark])
  return [dark, setDark] as const
}

export default function Shell() {
  const { resources, email, network } = useAdmin()
  const [menu, setMenu] = useState(false)
  const [dark, setDark] = useTheme()
  const loc = useLocation()
  useEffect(() => setMenu(false), [loc.pathname])
  const groups = [...new Set(resources.map((r) => r.group))]
  const signOut = async () => {
    await api.logout().catch(() => {})
    setSession(null)
  }
  const link = ({ isActive }: { isActive: boolean }) => cx('flex items-center gap-2.5 rounded-xl px-3 py-1.5 text-sm transition-colors', isActive ? 'bg-fg font-medium text-ink' : 'text-dim hover:bg-raise hover:text-fg')

  const nav = (
    <nav className="space-y-5 px-3 pb-6" aria-label="Admin">
      <div className="space-y-0.5">
        <NavLink to="/" end className={link}>
          <Gauge className="size-4" /> Overview
        </NavLink>
      </div>
      {groups.map((g) => {
        const Icon = GROUP_ICON[g] ?? Server
        return (
          <div key={g}>
            <p className="micro mb-1.5 flex items-center gap-1.5 px-3">
              <Icon className="size-3" /> {g}
            </p>
            <div className="space-y-0.5">
              {resources
                .filter((r) => r.group === g)
                .map((r) => (
                  <NavLink key={r.key} to={`/r/${r.key}`} className={link}>
                    {r.label}
                  </NavLink>
                ))}
              {g === 'System' && (
                <>
                  <NavLink to="/staff" className={link}>
                    <ShieldCheck className="size-4" /> Manage staff
                  </NavLink>
                  <NavLink to="/system" className={link}>
                    <Server className="size-4" /> Server and database
                  </NavLink>
                </>
              )}
            </div>
          </div>
        )
      })}
    </nav>
  )

  const brand = (
    <div className="flex items-center gap-2">
      <img src="/favicon.svg" alt="" className="size-7" />
      <span className="font-display font-semibold">Klyro Admin</span>
      {network && <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-semibold', network === 'mainnet' ? 'bg-bad/12 text-bad' : 'bg-raise text-dim')}>{network}</span>}
    </div>
  )
  const foot = (
    <div className="space-y-2 border-t border-line p-3">
      <p className="truncate px-3 text-xs text-dim" title={email}>
        {email}
      </p>
      <div className="flex gap-1">
        <button onClick={() => setDark(!dark)} className="flex flex-1 items-center gap-2 rounded-xl px-3 py-1.5 text-sm text-dim hover:bg-raise hover:text-fg">
          {dark ? <Sun className="size-4" /> : <Moon className="size-4" />} {dark ? 'Light' : 'Dark'}
        </button>
        <button onClick={signOut} className="flex flex-1 items-center gap-2 rounded-xl px-3 py-1.5 text-sm text-dim hover:bg-raise hover:text-fg">
          <LogOut className="size-4" /> Sign out
        </button>
      </div>
    </div>
  )

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_1fr]">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-panel lg:flex">
        <div className="px-6 py-5">{brand}</div>
        <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
        {foot}
      </aside>
      {/* Phone top bar and menu */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-panel/90 px-4 py-3 backdrop-blur lg:hidden">
        {brand}
        <button onClick={() => setMenu(true)} aria-label="Open menu" className="grid size-10 place-items-center rounded-full hover:bg-raise">
          <Menu className="size-5" />
        </button>
      </header>
      {menu && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink/60" onClick={() => setMenu(false)} />
          <div role="dialog" aria-modal aria-label="Menu" className="absolute inset-y-0 left-0 flex w-[min(20rem,85vw)] flex-col bg-panel shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4">
              {brand}
              <button onClick={() => setMenu(false)} aria-label="Close menu" className="grid size-9 place-items-center rounded-full hover:bg-raise">
                <X className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
            {foot}
          </div>
        </div>
      )}
      <main className="min-w-0 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <Outlet />
      </main>
    </div>
  )
}

export function PageHead({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {sub && <p className="mt-1 text-sm text-dim">{sub}</p>}
      </div>
      {children}
    </div>
  )
}
