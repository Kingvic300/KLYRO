import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import './index.css'
import { api, onSession, session, setSession, type ResourceInfo } from './lib/api'
import { AdminProvider } from './lib/context'
import { ErrorBox, Loading, Toaster } from './components/ui'
import Login from './pages/Login'
import Shell from './pages/Shell'
import Overview from './pages/Overview'
import Resource from './pages/Resource'
import User from './pages/User'
import Staff from './pages/Staff'
import System from './pages/System'

function App() {
  const [s, setS] = useState(session)
  useEffect(() => onSession(() => setS(session())), [])
  const [ready, setReady] = useState<{ resources: ResourceInfo[]; network: string | null; email: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!s) return setReady(null)
    setError(null)
    Promise.all([api.me(), api.catalog(), api.overview().catch(() => null)]).then(
      ([me, cat, ov]) => setReady({ email: me.email, resources: cat.resources, network: ov?.network ?? null }),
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
  if (!ready) return <Loading text="Opening Klyro Admin…" />
  return (
    <AdminProvider value={ready}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Overview />} />
          <Route path="r/:key" element={<Resource />} />
          <Route path="users/:address" element={<User />} />
          <Route path="staff" element={<Staff />} />
          <Route path="system" element={<System />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </AdminProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
      <Toaster />
    </BrowserRouter>
  </StrictMode>,
)
