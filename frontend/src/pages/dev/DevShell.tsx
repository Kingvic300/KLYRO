import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '../../components/Logo'
import { ThemeToggle } from '../../components/ui'

/** The developer area's own frame: separate from the wallet app. */
export function DevShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-dvh">
      <header className="border-b border-line bg-panel/80 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-5">
          <div className="flex items-center gap-2">
            <Logo to="/console" />
            <span className="rounded-full bg-raise px-2 py-0.5 text-xs font-medium text-dim">Developers</span>
          </div>
          <nav className="ml-auto flex items-center gap-1 text-sm">
            <Link to="/developers" className="rounded-full px-3 py-1.5 text-dim hover:bg-raise hover:text-fg">Docs</Link>
            <Link to="/console" className="rounded-full px-3 py-1.5 text-dim hover:bg-raise hover:text-fg">Console</Link>
            <Link to="/app" className="hidden rounded-full px-3 py-1.5 text-dim hover:bg-raise hover:text-fg sm:inline">Wallet</Link>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main className={`mx-auto px-5 py-10 ${wide ? 'max-w-6xl' : 'max-w-3xl'}`}>{children}</main>
    </div>
  )
}
