/**
 * The developer console: the developer's own area, outside the wallet app. Signed in with a Klyro account;
 * unlocked once with an invite code; then an overview, a page for each app, and the balance.
 */
import { useMemo, useState } from 'react'
import { Link, Navigate, Route, Routes } from 'react-router-dom'
import { Fingerprint } from 'lucide-react'
import LockScreen from '../app/LockScreen'
import Onboard from '../app/Onboard'
import { PhoneHandoff } from '../../components/PhoneHandoff'
import { StellarGate, usePrivate } from '../../components/StellarGate'
import { StellarReviewHost } from '../../components/StellarReview'
import { toast } from '../../components/Toast'
import { Button, Field, SkeletonPanel } from '../../components/ui'
import { useIdleLock, useSessionExpiry } from '../../lib/autoLock'
import { isPhone } from '../../lib/passkey'
import { useStore } from '../../lib/store'
import { devApps, developer, myAddress } from '../../lib/stellar'
import { AppPage } from './AppPage'
import { Balance } from './Balance'
import { DevShell } from './DevShell'
import { Door } from './Door'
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
  if (!account) return <SignIn />
  if (locked)
    return (
      <Door title="Unlock your console" text="Your apps, API keys, webhooks and balance are behind this lock.">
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

/** Nobody is signed in: a code to scan on a computer, one button on a phone. The account is made in the same step. */
function SignIn() {
  const [here, setHere] = useState(false)
  if (here) return <Onboard here onBack={() => setHere(false)} />
  return (
    <Door title="Get your API key" text="Sign in, enter your invite code, and make an app. Your key is ready at once." step={1}>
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
  const status = usePrivate((a) => developer.status(a))
  if (status.data?.approved) return <Inside company={status.data.company} />
  if (status.needsSignIn)
    return (
      <Door title="Confirm it's you" text="One check opens your apps, API keys and balance.">
        <h2 className="font-display text-3xl font-semibold tracking-tight">Your fingerprint or face</h2>
        <p className="mt-2 text-lg text-dim">After this, unlocking is enough.</p>
        <Button variant="primary" className="mt-8 h-14 w-full text-base!" onClick={status.signIn}><Fingerprint className="size-5" /> Confirm with fingerprint or face</Button>
      </Door>
    )
  if (status.data) return <Redeem onDone={status.reload} />
  return (
    <Door title="Developer console" text="Your apps, API keys, webhooks and balance.">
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
        <Button type="submit" variant="primary" className="h-14 w-full text-base!" disabled={busy || code.trim().length < 6}>{busy ? 'Checking…' : 'Open the console'}</Button>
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
        <Button variant="primary" className="h-14 w-full text-base!" onClick={list.needsSignIn ? list.signIn : billing.signIn}><Fingerprint className="size-5" /> Confirm with fingerprint or face</Button>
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
          <Route path="balance" element={<Balance d={billing.data} onSent={billing.reload} />} />
          <Route path="*" element={<Navigate to="/console" replace />} />
        </Routes>
      )}
      <StellarReviewHost />
    </DevShell>
  )
}
