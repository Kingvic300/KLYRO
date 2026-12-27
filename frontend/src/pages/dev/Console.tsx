/**
 * The developer console: the developer's own area, outside the wallet app. One way in for everyone: ask for
 * access or sign in, enter the invite code once, then an overview and a page for each app.
 */
import { Busy } from '../../components/Spin'
import { useMemo, useState } from 'react'
import { Link, Navigate, Route, Routes, useSearchParams } from 'react-router-dom'
import { Fingerprint } from 'lucide-react'
import LockScreen from '../app/LockScreen'
import Onboard from '../app/Onboard'
import { PhoneHandoff } from '../../components/PhoneHandoff'
import { StellarGate, usePrivate } from '../../components/StellarGate'
import { toast } from '../../components/Toast'
import { Button, Field, SkeletonPanel } from '../../components/ui'
import { useIdleLock, useSessionExpiry } from '../../lib/autoLock'
import { isPhone } from '../../lib/passkey'
import { useStore } from '../../lib/store'
import { devApps, developer, myAddress } from '../../lib/stellar'
import { AppPage } from './AppPage'
import { DevShell } from './DevShell'
import { ASKED, Door } from './Door'
import { NewApp, type FreshKey } from './NewApp'
import { Overview } from './Overview'
import { LoadError } from './parts'

const quiet = 'font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg'

export default function Console() {
  const account = useStore((s) => s.account)
  const locked = useStore((s) => s.locked)
  const linked = useStore((s) => !!s.stellar?.address)
  const minutes = useStore((s) => s.autoLockMinutes)
  useIdleLock(minutes, !!account && !locked)
  useSessionExpiry(!!account && !locked)
  const ready = useReady()
  if (!account) return ready ? <SignIn /> : <Start />
  if (locked)
    return (
      <Door title="Unlock your console" text="Your apps, API keys and webhooks are behind this lock.">
        <LockScreen place="console" inside />
      </Door>
    )
  if (!linked)
    return (
      <Door title="Get your API key" text="Setting up your Klyro account. You use it to sign in here." step={1}>
        <StellarGate>{null}</StellarGate>
      </Door>
    )
  return <Access />
}

/** Whether to skip the first question: they asked for access from this browser, or said they have a code or an account. */
function useReady() {
  const [params] = useSearchParams()
  return params.has('signin') || localStorage.getItem(ASKED) === '1'
}

/** The first question, for anyone we can't tell has been invited: ask for access, or carry on. */
function Start({ signedIn = false }: { signedIn?: boolean }) {
  return (
    <Door title="Get your API key" text="Request access first. Once we approve it, we email you an invite code that opens the console." step={0}>
      <h2 className="font-display text-3xl font-semibold tracking-tight">New to Klyro Connect?</h2>
      <p className="mt-2 text-lg text-dim">Tell us what you are building. We review every request.</p>
      <Link to="/developers/apply" className="mt-8 flex h-14 w-full items-center justify-center rounded-full bg-acid px-6 font-semibold text-on-acid hover:bg-acid-hi">Request access</Link>
      <div className="mt-8 border-t border-line pt-6">
        <p className="font-medium">{signedIn ? 'Already approved?' : 'Already approved, or been here before?'}</p>
        <Link to="?signin" className="mt-4 flex h-14 w-full items-center justify-center rounded-full border border-line-strong px-6 font-medium hover:border-fg">{signedIn ? 'Enter invite code' : 'Sign in'}</Link>
      </div>
    </Door>
  )
}

/** Nobody is signed in: a code to scan on a computer, one button on a phone. The account is made in the same step. */
function SignIn() {
  const [here, setHere] = useState(false)
  if (here) return <Onboard here onBack={() => setHere(false)} />
  return (
    <Door title="Sign in to the console" text="New developers enter their invite code next, then make an app and copy its key." step={1}>
      <h2 className="font-display text-3xl font-semibold tracking-tight">Sign in with Klyro</h2>
      <p className="mt-2 text-lg text-dim">New here? The same step makes your account. Klyro pays to create it.</p>
      <div className="mt-8">
        {isPhone() ? (
          <Button variant="primary" className="h-14 w-full text-base!" onClick={() => setHere(true)}><Fingerprint className="size-5" /> Sign in or make an account</Button>
        ) : (
          <>
            <PhoneHandoff />
            <Button className="mt-8 h-12 w-full text-[15px]!" onClick={() => setHere(true)}><Fingerprint className="size-5" /> Use this computer instead</Button>
          </>
        )}
      </div>
      <p className="mt-8 border-t border-line pt-6 text-dim">
        Access is by invitation. <Link to="/developers/apply" className={quiet}>Request access</Link>
      </p>
    </Door>
  )
}

/** Signed in: has this account been let in yet? */
function Access() {
  const ready = useReady()
  const status = usePrivate((a) => developer.status(a))
  if (status.data?.approved) return <Inside company={status.data.company} />
  if (status.needsSignIn)
    return (
      <Door title="Confirm it's you" text="One check opens your apps and API keys.">
        <h2 className="font-display text-3xl font-semibold tracking-tight">Your fingerprint or face</h2>
        <p className="mt-2 text-lg text-dim">After this, unlocking is enough.</p>
        <Button variant="primary" className="mt-8 h-14 w-full text-base!" onClick={status.signIn}><Fingerprint className="size-5" /> Confirm</Button>
      </Door>
    )
  if (status.data) return ready ? <Redeem onDone={status.reload} /> : <Start signedIn />
  return (
    <Door title="Developer console" text="Your apps, API keys and webhooks.">
      {status.error ? <LoadError what="your developer access" why={status.error} onRetry={status.reload} /> : <SkeletonPanel rows={3} />}
    </Door>
  )
}

function Redeem({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    const address = myAddress()
    if (!address) return
    setBusy(true)
    try {
      const r = await developer.redeem(address, code.trim())
      toast.success('You are in', r.company ? `Welcome, ${r.company}.` : undefined)
      onDone()
    } catch (e) {
      toast.error('Code not accepted', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Door title="Enter your invite code" text="It opens the console for the Klyro account you are signed in with. You do this once." step={2}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && code.trim().length >= 6) submit()
        }}
      >
        <Field label="Invite code" placeholder="KLY-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="one-time-code" autoFocus className="[&_input]:h-16 [&_input]:font-mono [&_input]:text-xl [&_input]:tracking-wider" />
        <Button type="submit" variant="primary" className="h-14 w-full text-base!" disabled={busy || code.trim().length < 6}>{busy ? <Busy>Checking…</Busy> : 'Open the console'}</Button>
      </form>
      <p className="mt-8 border-t border-line pt-6 text-dim">
        No code yet? <Link to="/developers/apply" className={quiet}>Request access</Link>. We email a code once your request is approved.
      </p>
    </Door>
  )
}

function Inside({ company }: { company: string | null }) {
  const list = usePrivate((a) => devApps.list(a))
  const billing = usePrivate((a) => developer.billing(a))
  const apps = list.data?.items
  const ids = useMemo(() => (apps ?? []).map((a) => a.id), [apps])
  // Each app's own days and totals, by app id.
  const usage = usePrivate(async (a) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await devApps.usage(a, id)] as const))), [ids.join()])
  // Held here and nowhere else: gone when the page is closed.
  const [fresh, setFresh] = useState<FreshKey | null>(null)
  const reload = () => {
    list.reload()
    billing.reload()
  }
  if (list.needsSignIn || billing.needsSignIn)
    return (
      <Door title="Confirm it's you" text="Your sign-in ended. One check opens the console again.">
        <Button variant="primary" className="h-14 w-full text-base!" onClick={list.needsSignIn ? list.signIn : billing.signIn}><Fingerprint className="size-5" /> Confirm</Button>
      </Door>
    )
  const error = (!apps && list.error) || (!billing.data && billing.error)
  const create = <NewApp first={!apps?.length} onCreated={(k) => (setFresh(k), reload())} />
  return (
    <DevShell company={company} apps={apps}>
      {error ? (
        <LoadError what="your console" why={error} onRetry={reload} />
      ) : !apps || !billing.data ? (
        <div className="space-y-6"><SkeletonPanel rows={2} /><SkeletonPanel rows={3} /></div>
      ) : (
        <Routes>
          <Route index element={apps.length ? <Overview apps={apps} billing={billing.data} usage={usage.data} /> : create} />
          <Route path="apps/new" element={create} />
          <Route path="apps/:id/:tab?" element={<AppPage apps={apps} usage={usage.data} billing={billing.data} fresh={fresh} setFresh={setFresh} onChange={reload} />} />
          <Route path="*" element={<Navigate to="/console" replace />} />
        </Routes>
      )}
    </DevShell>
  )
}
