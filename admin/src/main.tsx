import { StrictMode, lazy, useEffect, useState } from 'react'
import { setChains } from './lib/format'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import './index.css'
import { api, onSession, session, setSession, type ResourceInfo } from './lib/api'
import { AdminProvider } from './lib/context'
import { ErrorBox, Sk, SkCard, SkList, Toaster } from './components/ui'
import Login from './pages/Login'
import Shell from './pages/Shell'
import Overview from './pages/Overview'
import Resource from './pages/Resource'
import User from './pages/User'
import Users from './pages/Users'
import Inbox from './pages/Inbox'
import { Confirmer } from './components/Confirm'
import type { Role } from './lib/roles'
import { reloadWhenNotLoaded } from './lib/notLoaded'

// Pages opened less often are fetched when first visited.
const Analytics = lazy(() => import('./pages/Analytics'))
const Staff = lazy(() => import('./pages/Staff'))
const ServerLog = lazy(() => import('./pages/ServerLog'))
const ErrorLog = lazy(() => import('./pages/ErrorLog'))
const Developers = lazy(() => import('./pages/Developers'))
const DeveloperPage = lazy(() => import('./pages/Developer'))
const Recover = lazy(() => import('./pages/Recover'))
const Compliance = lazy(() => import('./pages/Compliance'))
const Treasury = lazy(() => import('./pages/Treasury'))
const Transactions = lazy(() => import('./pages/Transactions'))
reloadWhenNotLoaded()

function App() {
  const [s, setS] = useState(session)
  useEffect(() => onSession(() => setS(session())), [])
  const [ready, setReady] = useState<{ resources: ResourceInfo[]; network: string | null; email: string; role: Role } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!s) return setReady(null)
    setError(null)
    Promise.all([api.me(), api.catalog(), api.overview().catch(() => null), api.chainList().catch(() => ({ items: ['stellar'] }))]).then(
      ([me, cat, ov, ch]) => {
        setChains(ch.items)
        setReady({ email: me.email, role: me.role, resources: cat.resources, network: ov?.network ?? null })
      },
      (e: Error) => setError(e.message),
    )
  }, [s, n])

  if (!s) return <Login />
  if (error)
    return (
      <div className="mx-auto max-w-lg py-20">
        <ErrorBox error={error} onRetry={() => setN(n + 1)} />
        <button className="mx-auto block text-sm text-dim" onClick={() => setSession(null)}>
          Sign out
        </button>
      </div>
    )
  if (!ready) return <BootSkeleton />
  return (
    <AdminProvider value={ready}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Overview />} />
          <Route path="inbox" element={<Inbox />} />
          <Route path="r/users" element={<Users />} />
          <Route path="r/:key" element={<Resource />} />
          <Route path="users/:address" element={<User />} />
          <Route path="recover" element={<Recover />} />
          <Route path="compliance" element={<Compliance />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="treasury" element={<Treasury />} />
          <Route path="transactions" element={<Transactions key="all" />} />
          <Route path="transactions/cross-chain" element={<Transactions key="cross" view="cross" />} />
          <Route path="transactions/deposits" element={<Transactions key="deposits" view="deposits" />} />
          <Route path="transactions/bills" element={<Transactions key="bills" view="bills" />} />
          <Route path="developers" element={<Developers />} />
          <Route path="developers/:owner" element={<DeveloperPage />} />
          <Route path="staff" element={<Staff />} />
          <Route path="system" element={<ServerLog />} />
          <Route path="errors" element={<ErrorLog />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </AdminProvider>
  )
}

/** The admin's shape while the catalog loads: sidebar on the left, a page on the right. */
function BootSkeleton() {
  return (
    <div role="status" aria-label="Opening Klyro Admin" className="min-h-dvh lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="hidden h-dvh flex-col border-r border-rail-line bg-rail lg:flex">
        <div className="flex items-center gap-2.5 px-5 py-4">
          <img src="/favicon.svg" alt="" className="size-7" />
          <div className="space-y-1.5 opacity-20">
            <Sk className="h-3.5 w-24" />
            <Sk className="h-2.5 w-16" />
          </div>
        </div>
        <div className="space-y-3 px-3 opacity-20">
          <Sk className="h-8 w-full rounded-lg" />
          {Array.from({ length: 7 }, (_, i) => (
            <Sk key={i} className={i % 3 ? 'ml-2.5 h-3 w-28' : 'ml-2.5 h-3 w-20'} />
          ))}
        </div>
      </aside>
      <main className="space-y-6 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <div>
          <Sk className="h-8 w-44" />
          <Sk className="mt-3 h-3.5 w-96 max-w-full" />
        </div>
        <SkCard>
          <SkList rows={3} avatar={false} />
        </SkCard>
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
      <Toaster />
      <Confirmer />
    </BrowserRouter>
  </StrictMode>,
)
