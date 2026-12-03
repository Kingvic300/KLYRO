import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDownToLine, Banknote, Check, CheckCircle2, Sparkles, Wallet } from 'lucide-react'
import { DevShell } from './DevShell'
import { Button, Field, Panel, cx } from '../../components/ui'
import { developer } from '../../lib/stellar'

const PRODUCTS = [
  { id: 'collect', short: 'Collect naira', title: 'Collect naira', icon: ArrowDownToLine, text: 'Users pay by bank transfer inside your app. You receive USDC on Stellar and a signed webhook to credit them.' },
  { id: 'payout', short: 'Pay out naira', title: 'Pay out naira', icon: Banknote, text: 'Send naira to any Nigerian bank account from your Stellar wallet. Failed payouts come back to you.' },
  { id: 'wallet', short: 'Klyro wallets', title: 'Klyro wallets in your app', icon: Wallet, text: 'People connect, pay and sign with their passkey wallet. No seed phrase, and fees are covered.' },
] as const
const VOLUMES = ['Just testing', 'Under 1,000', '1,000 to 10,000', 'Over 10,000']

/** Public form: request developer access. Klyro reviews it and emails an invite code. */
export default function Apply() {
  const [f, setF] = useState({ name: '', company: '', email: '', website: '', useCase: '', volume: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [sent, setSent] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const submit = async () => {
    setBusy(true)
    setErr('')
    try {
      await developer.apply({ name: f.name.trim(), company: f.company.trim(), email: f.email.trim(), website: f.website.trim() || undefined, useCase: (picked.length ? `Needs: ${PRODUCTS.filter((x) => picked.includes(x.id)).map((x) => x.short).join(', ')}. ` : '') + f.useCase.trim(), volume: f.volume ? `${f.volume} payments a month` : undefined })
      setSent(true)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const words = f.useCase.trim().length
  const missing = f.name.trim().length < 2 ? 'Add your name' : f.company.trim().length < 2 ? 'Add your company or app' : !/\S+@\S+\.\S+/.test(f.email) ? 'Add a work email' : f.website && !/^https?:\/\/\S+\.\S+/.test(f.website) ? 'Check the website address' : words < 20 ? 'Tell us what you will build' : ''
  return (
    <DevShell>
      <div className="mx-auto grid max-w-6xl items-start gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-14">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-acid/15 px-3 py-1 text-xs font-medium text-acid-ink">
            <Sparkles className="size-3.5" /> Invite only
          </span>
          <h1 className="mt-4 font-display text-5xl font-semibold tracking-tight">Build with Klyro</h1>
          <p className="mt-4 text-lg text-dim">Naira in, naira out and passkey wallets for your app, settled in USDC on Stellar. Tell us what you're building and we'll email you an invite.</p>

          <div className="mt-8 space-y-2">
            {PRODUCTS.map((x) => (
              <div key={x.id} className="flex gap-3.5 rounded-2xl border border-line bg-panel p-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-raise">
                  <x.icon className="size-5" />
                </span>
                <span>
                  <span className="block font-medium">{x.title}</span>
                  <span className="block text-sm text-dim">{x.text}</span>
                </span>
              </div>
            ))}
          </div>

          <p className="micro mt-10 mb-3">How it works</p>
          <ol className="grid gap-3 sm:grid-cols-3">
            {[
              ['Apply', 'Two minutes, this form.'],
              ['Get an invite', 'We reply by email, usually within two working days.'],
              ['Sign in', 'Open the console with your Klyro wallet and create API keys.'],
            ].map(([t, d], i) => (
              <li key={t} className="text-sm">
                <span className="grid size-7 place-items-center rounded-full bg-fg font-display text-xs font-bold text-ink">{i + 1}</span>
                <span className="mt-2 block font-medium">{t}</span>
                <span className="block text-dim">{d}</span>
              </li>
            ))}
          </ol>
        </div>

        <div className="lg:sticky lg:top-6">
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
              <form
                className="space-y-6 p-6 sm:p-7"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!missing) submit()
                }}
              >
                <div>
                  <p className="font-display text-xl font-semibold">Request access</p>
                  <p className="mt-1 text-sm text-dim">
                    Have an invite code already? <Link to="/console" className="font-medium text-fg underline underline-offset-2">Open the console</Link>
                  </p>
                </div>

                <fieldset>
                  <legend className="micro mb-2">What do you need?</legend>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {PRODUCTS.map((x) => {
                      const on = picked.includes(x.id)
                      return (
                        <button
                          key={x.id}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setPicked(on ? picked.filter((y) => y !== x.id) : [...picked, x.id])}
                          className={cx('relative flex items-center gap-2 rounded-2xl border p-3 text-left text-sm transition-colors sm:flex-col sm:items-start', on ? 'border-acid-ink bg-acid/10 font-medium' : 'border-line text-dim hover:border-line-strong hover:text-fg')}
                        >
                          <x.icon className="size-4.5 shrink-0" />
                          {x.short}
                          {on && <Check className="absolute top-2 right-2 size-3.5 text-acid-ink" strokeWidth={3} />}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Your name" value={f.name} onChange={set('name')} autoComplete="name" />
                  <Field label="Company or app" value={f.company} onChange={set('company')} autoComplete="organization" />
                  <Field label="Work email" type="email" value={f.email} onChange={set('email')} autoComplete="email" />
                  <Field label="Website (optional)" placeholder="https://" value={f.website} onChange={set('website')} />
                </div>

                <label className="block">
                  <span className="mb-1.5 flex items-baseline justify-between">
                    <span className="micro">What will you build?</span>
                    <span className={cx('text-xs tabular-nums', words >= 20 ? 'text-mint' : 'text-faint')}>{words >= 20 ? <Check className="inline size-3.5" strokeWidth={3} /> : `${words}/20`}</span>
                  </span>
                  <textarea
                    value={f.useCase}
                    onChange={set('useCase')}
                    rows={4}
                    maxLength={1900}
                    placeholder="Our users buy in-game credits with naira, and we pay out winnings to their bank accounts."
                    className="w-full resize-none rounded-xl border border-line-strong bg-ink px-3.5 py-3 text-sm focus:border-acid-ink focus:outline-none"
                  />
                </label>

                <fieldset>
                  <legend className="micro mb-2">Payments a month (optional)</legend>
                  <div className="flex flex-wrap gap-1.5">
                    {VOLUMES.map((v) => (
                      <button key={v} type="button" aria-pressed={f.volume === v} onClick={() => setF({ ...f, volume: f.volume === v ? '' : v })} className={cx('h-9 rounded-full border px-3.5 text-sm transition-colors', f.volume === v ? 'border-acid-ink bg-acid/15 font-medium' : 'border-line text-dim hover:text-fg')}>
                        {v}
                      </button>
                    ))}
                  </div>
                </fieldset>

                {err && <p className="rounded-xl bg-bad/10 px-4 py-3 text-sm text-bad">{err}</p>}
                <div>
                  <Button type="submit" variant="primary" className="h-12 w-full text-base" disabled={!!missing || busy}>
                    {busy ? 'Sending…' : missing || 'Request access'}
                  </Button>
                  <p className="mt-2 text-center text-xs text-dim">We only use these details to review your request.</p>
                </div>
              </form>
            </Panel>
          )}
        </div>
      </div>
    </DevShell>
  )
}
