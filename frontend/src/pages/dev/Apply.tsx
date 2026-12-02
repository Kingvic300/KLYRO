import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { DevShell } from './DevShell'
import { Button, Field, Panel } from '../../components/ui'
import { developer } from '../../lib/stellar'

/** Public form: request developer access. Klyro reviews it and emails an invite code. */
export default function Apply() {
  const [f, setF] = useState({ name: '', company: '', email: '', website: '', useCase: '', volume: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [sent, setSent] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const ready = f.name.trim().length >= 2 && f.company.trim().length >= 2 && /\S+@\S+\.\S+/.test(f.email) && f.useCase.trim().length >= 20 && (!f.website || /^https?:\/\/\S+\.\S+/.test(f.website))
  const submit = async () => {
    setBusy(true)
    setErr('')
    try {
      await developer.apply({ name: f.name.trim(), company: f.company.trim(), email: f.email.trim(), website: f.website.trim() || undefined, useCase: f.useCase.trim(), volume: f.volume.trim() || undefined })
      setSent(true)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <DevShell>
      <div className="grid items-start gap-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="max-w-xl">
        <h1 className="font-display text-5xl font-semibold tracking-tight">Build with Klyro</h1>
        <p className="mt-4 text-lg text-dim">Access is by invitation. Tell us about your app; once we approve it, we email you an invite code for the developer console.</p>
        <ul className="mt-8 space-y-4 text-sm">
          {[
            ['Collect naira', 'Your users pay by bank transfer inside your app; you receive USDC on Stellar, with a signed webhook to credit them.'],
            ['Pay out naira', 'Send naira to any Nigerian bank account from your own Stellar wallet. Failed payouts come back to you.'],
            ['Klyro wallets in your app', 'Let people connect, pay and sign with their passkey wallet: no seed phrase, fees covered.'],
          ].map(([t, d]) => (
            <li key={t} className="flex gap-3">
              <span className="mt-1.5 size-2 shrink-0 rounded-full bg-acid" />
              <span>
                <span className="block font-medium">{t}</span>
                <span className="text-dim">{d}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        {sent ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 p-10 text-center">
              <CheckCircle2 className="size-12 text-mint" />
              <p className="font-display text-2xl font-semibold">Request received</p>
              <p className="max-w-md text-sm text-dim">We'll review it and email {f.email} with an invite code once it's approved. Meanwhile, read the docs or create your Klyro wallet: you'll sign in to the console with it.</p>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                <Link to="/developers">
                  <Button>Read the docs</Button>
                </Link>
                <Link to="/app">
                  <Button variant="primary">Create your Klyro wallet</Button>
                </Link>
              </div>
            </div>
          </Panel>
        ) : (
          <Panel>
            <div className="space-y-4 p-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Your name" value={f.name} onChange={set('name')} autoComplete="name" />
                <Field label="Company or app" value={f.company} onChange={set('company')} autoComplete="organization" />
                <Field label="Work email" type="email" value={f.email} onChange={set('email')} autoComplete="email" />
                <Field label="Website (optional)" placeholder="https://" value={f.website} onChange={set('website')} />
              </div>
              <label className="block">
                <span className="micro mb-1.5 block">What will you build?</span>
                <textarea
                  value={f.useCase}
                  onChange={set('useCase')}
                  rows={5}
                  placeholder="For example: our users buy in-game credits with naira, and we pay out winnings to their bank accounts."
                  className="w-full rounded-xl border border-line-strong bg-ink px-3 py-2.5 text-sm"
                />
                <span className="mt-1 block text-xs text-dim">At least 20 characters.</span>
              </label>
              <Field label="Expected volume (optional)" placeholder="e.g. 500 payments a month" value={f.volume} onChange={set('volume')} />
              {err && <p className="text-sm text-bad">{err}</p>}
              <Button variant="primary" className="h-12 w-full" disabled={!ready || busy} onClick={submit}>
                {busy ? 'Sending…' : 'Request access'}
              </Button>
              <p className="text-xs text-dim">
                Already have an invite code? <Link to="/console" className="font-medium text-fg underline underline-offset-2">Open the console</Link>
              </p>
            </div>
          </Panel>
        )}
      </div>
      </div>
    </DevShell>
  )
}
