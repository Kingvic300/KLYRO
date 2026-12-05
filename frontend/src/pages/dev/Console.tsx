import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { BadgeCheck, KeyRound } from 'lucide-react'
import { DevShell } from './DevShell'
import { DevApps } from '../app/DevDashboard'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, Field, Panel, SkeletonPanel } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { developer, myAddress } from '../../lib/stellar'
import { Overview, Pricing, QuickStart, TopUp } from './Billing'

/**
 * The developer console: the developer's own area, outside the wallet app. Signed in with a Klyro
 * wallet; unlocked once with an invite code; then apps, API keys, webhooks and payout addresses.
 */
export default function Console() {
  const account = useStore((s) => s.account)
  const locked = useStore((s) => s.locked)
  return (
    <DevShell wide>
      <h1 className="font-display text-4xl font-semibold tracking-tight">Developer console</h1>
      <p className="mt-2 mb-8 max-w-2xl text-dim">Your apps, API keys, webhooks, balance and where naira payouts go.</p>
      {!account || locked ? (
        <Panel label="Sign in">
          <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
            <p className="max-w-xl text-sm text-dim">
              {account ? 'Your Klyro wallet is locked. Unlock it, then come back here.' : 'You sign in to the console with your Klyro wallet: a passkey, no password. Create one or sign in, then come back here.'}
            </p>
            <Link to="/app">
              <Button variant="primary">{account ? 'Unlock your wallet' : 'Sign in with Klyro'}</Button>
            </Link>
          </div>
        </Panel>
      ) : (
        <StellarGate>
          <Gate />
        </StellarGate>
      )}
    </DevShell>
  )
}

function Gate() {
  const status = usePrivate((a) => developer.status(a))
  if (status.needsSignIn)
    return (
      <Panel label="Developer access">
        <SignInPrompt onSignIn={status.signIn} what="your developer access" />
      </Panel>
    )
  if (!status.data) return <SkeletonPanel rows={3} />
  if (!status.data.approved) return <Redeem onDone={status.reload} />
  return <Approved company={status.data.company} />
}

function Approved({ company }: { company: string | null }) {
  const billing = usePrivate((a) => developer.billing(a))
  const topUp = useRef<HTMLDivElement>(null)
  const d = billing.data
  if (billing.needsSignIn)
    return (
      <Panel label="Developer console">
        <SignInPrompt onSignIn={billing.signIn} what="your balance and apps" />
      </Panel>
    )
  return (
    <div className="space-y-6">
      <p className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1 text-sm text-dim">
        <BadgeCheck className="size-4 text-acid-ink" /> Developer access{company ? ` for ${company}` : ''}
      </p>
      {d ? <Overview d={d} onTopUp={() => topUp.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })} /> : <SkeletonPanel rows={2} />}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <DevApps />
        <aside className="space-y-5">
          <div ref={topUp} className="scroll-mt-6">{d ? <TopUp d={d} onSent={billing.reload} /> : <SkeletonPanel rows={3} />}</div>
          {d && <Pricing d={d} />}
          <QuickStart />
        </aside>
      </div>
    </div>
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
      toast.success('Developer access unlocked', r.company ? `Welcome, ${r.company}.` : undefined)
      onDone()
    } catch (e) {
      toast.error('Code not accepted', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel label="Enter your invite code" aside={<KeyRound className="size-3.5 text-dim" />}>
        <div className="space-y-3 p-6">
          <p className="text-sm text-dim">Approved developers get a code by email. It unlocks the console for the Klyro wallet you're signed in with, once.</p>
          <Field label="Invite code" placeholder="KLY-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="one-time-code" />
          <Button variant="primary" className="w-full" disabled={busy || code.trim().length < 6} onClick={submit}>
            {busy ? 'Checking…' : 'Unlock the console'}
          </Button>
        </div>
      </Panel>
      <Panel label="No code yet?">
        <div className="space-y-3 p-6 text-sm text-dim">
          <p>Developer access is by invitation. Tell us what you're building; we review every request and email a code once it's approved.</p>
          <Link to="/developers/apply">
            <Button>Request access</Button>
          </Link>
        </div>
      </Panel>
    </div>
  )
}
