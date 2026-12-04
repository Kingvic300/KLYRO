import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet } from 'react-router-dom'
import { AppWindow, Banknote, Fingerprint, Inbox, LayoutDashboard, LogOut, ShieldCheck, Store, UserCheck, Users } from 'lucide-react'
import { Logo } from '../../components/Logo'
import { Button, Field, Panel, ThemeToggle, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { stellarToken } from '../../lib/stellar'
import { adminSignIn, adminToken, adminWithToken, setAdminToken, type Me } from '../../lib/admin'

const NAV = [
  { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/admin/developers', label: 'Developers', icon: Users },
  { to: '/admin/merchants', label: 'Merchants', icon: Store },
  { to: '/admin/identity', label: 'Identity', icon: UserCheck },
  { to: '/admin/deposits', label: 'Deposits', icon: Inbox },
  { to: '/admin/naira', label: 'Naira', icon: Banknote },
  { to: '/admin/apps', label: 'Apps', icon: AppWindow },
]

/** Klyro Admin: staff only. Sign in once per tab with your Klyro wallet's passkey. */
export default function AdminShell() {
  const [me, setMe] = useState<Me | null>(null)
  const [checking, setChecking] = useState(true)
  // Already signed in this tab (a wallet session or the token)? Check quietly, without a passkey prompt.
  useEffect(() => {
    if (!adminToken() && !stellarToken()) return setChecking(false)
    adminSignIn().then(setMe, () => {}).finally(() => setChecking(false))
  }, [])
  const signOut = () => (setAdminToken(null), setMe(null))

  if (!me) return <SignIn checking={checking} onIn={setMe} />
  const link = ({ isActive }: { isActive: boolean }) => cx('flex h-10 items-center gap-3 rounded-xl px-3 text-sm transition-colors', isActive ? 'bg-raise font-semibold text-fg' : 'text-dim hover:bg-raise/60 hover:text-fg')
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-panel px-4 py-5 lg:flex">
        <div className="flex items-center gap-2 px-2">
          <Logo to="/admin" />
          <span className="rounded-full bg-fg px-2 py-0.5 text-[11px] font-semibold text-ink">Admin</span>
        </div>
        <nav className="mt-8 space-y-1">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={link}>
              <n.icon className="size-4" /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto space-y-2 border-t border-line pt-4">
          <p className="flex items-center gap-2 px-3 text-xs text-dim">
            <ShieldCheck className="size-3.5" /> {me.by === 'wallet' ? `Staff wallet ${me.address.slice(0, 4)}…${me.address.slice(-4)}` : 'Signed in with the admin token'}
          </p>
          <div className="flex items-center justify-between gap-2">
            <button onClick={signOut} className="flex h-10 items-center gap-3 rounded-xl px-3 text-sm text-dim hover:bg-raise/60 hover:text-fg">
              <LogOut className="size-4" /> Sign out
            </button>
            <ThemeToggle />
          </div>
        </div>
      </aside>
      <header className="sticky top-0 z-20 border-b border-line bg-panel/90 backdrop-blur lg:hidden">
        <div className="flex h-14 items-center gap-2 px-4">
          <Logo to="/admin" />
          <span className="rounded-full bg-fg px-2 py-0.5 text-[11px] font-semibold text-ink">Admin</span>
          <button onClick={signOut} className="ml-auto text-sm text-dim">Sign out</button>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-2">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx('shrink-0 rounded-full px-3 py-1.5 text-sm', isActive ? 'bg-fg text-ink' : 'text-dim')}>
              {n.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="min-w-0 px-5 py-8 sm:px-8 lg:px-12 lg:py-10">
        <Outlet />
      </main>
    </div>
  )
}

function SignIn({ checking, onIn }: { checking: boolean; onIn: (m: Me) => void }) {
  const linked = useStore((s) => s.stellar?.address)
  const [busy, setBusy] = useState(false)
  const [needToken, setNeedToken] = useState(false)
  const [token, setToken] = useState('')
  const hasWallet = !!linked

  const withPasskey = async () => {
    setBusy(true)
    try {
      onIn(await adminSignIn())
    } catch (e) {
      const err = e as Error & { status?: number }
      if (err.status === 401) setNeedToken(true)
      else toast.error('Could not sign in', err.message)
    } finally {
      setBusy(false)
    }
  }
  const withToken = async () => {
    setBusy(true)
    try {
      const r = await adminWithToken(token)
      if (r.added) {
        toast.success('This wallet is now staff', 'Next time, just sign in with your passkey.')
        onIn(await adminSignIn())
      } else {
        setAdminToken(token) // no wallet on this device: the token works for this tab only
        onIn({ staff: true, by: 'token' })
      }
    } catch (e) {
      toast.error('Not accepted', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-dvh place-items-center px-5 py-10">
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center gap-2">
          <Logo to="/admin" />
          <span className="rounded-full bg-fg px-2 py-0.5 text-[11px] font-semibold text-ink">Admin</span>
        </div>
        <div>
          <h1 className="font-display text-4xl font-semibold tracking-tight">Klyro Admin</h1>
          <p className="mt-2 text-dim">For Klyro staff: developers, merchants, identity reviews, deposits, naira orders and apps.</p>
        </div>
        {checking ? (
          <Panel>
            <p className="p-6 text-sm text-dim">Checking…</p>
          </Panel>
        ) : (
          <Panel>
            <div className="space-y-4 p-6">
              {!needToken && (
                <>
                  <Button variant="primary" className="h-12 w-full" disabled={busy} onClick={withPasskey}>
                    <Fingerprint className="size-5" /> {busy ? 'Confirm with your passkey…' : 'Sign in with your passkey'}
                  </Button>
                  <p className="text-xs text-dim">
                    First time? <button onClick={() => setNeedToken(true)} className="underline underline-offset-2">Use the admin token once</button> to make this wallet staff.
                  </p>
                </>
              )}
              {needToken && (
                <>
                  {hasWallet ? (
                    <p className="text-sm text-dim">Enter the admin token once to make this Klyro wallet staff. After that, your passkey is enough.</p>
                  ) : (
                    <p className="text-sm text-dim">
                      There's no Klyro wallet on this device, so the token works for this tab only.{' '}
                      <Link to="/app" className="font-medium text-fg underline underline-offset-2">Open your wallet</Link> first to sign in by passkey next time.
                    </p>
                  )}
                  <Field label="Admin token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value.trim())} />
                  <Button variant="primary" className="h-12 w-full" disabled={busy || token.length < 24} onClick={withToken}>
                    {busy ? 'Checking…' : hasWallet ? 'Make this wallet staff' : 'Continue with the token'}
                  </Button>
                </>
              )}
            </div>
          </Panel>
        )}
      </div>
    </div>
  )
}
