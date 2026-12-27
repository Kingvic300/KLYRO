/** Asking for developer access. Klyro reviews each request and emails an invite code. */
import { Busy } from '../../components/Spin'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDownToLine, Banknote, Check, Wallet } from 'lucide-react'
import { ASKED, Door } from './Door'
import { Button, Field, cx } from '../../components/ui'
import { developer } from '../../lib/stellar'
import { ErrorToast } from '../../components/Toast'

const PRODUCTS = [
  { id: 'collect', short: 'Collect naira', icon: ArrowDownToLine, text: 'People pay by bank transfer. You receive USDC on Stellar.' },
  { id: 'payout', short: 'Pay out naira', icon: Banknote, text: 'Send to any Nigerian bank account.' },
  { id: 'wallet', short: 'Klyro accounts', icon: Wallet, text: 'People connect and pay from your website.' },
] as const
const VOLUMES = ['Just testing', 'Under 1,000', '1,000 to 10,000', 'Over 10,000']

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
      localStorage.setItem(ASKED, '1')
      setSent(true)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const written = f.useCase.trim().length
  const missing = f.name.trim().length < 2 ? 'Add your name' : f.company.trim().length < 2 ? 'Add your company or app' : !/\S+@\S+\.\S+/.test(f.email) ? 'Add your work email' : f.website && !/^https?:\/\/\S+\.\S+/.test(f.website) ? 'Write the website like https://chess.example' : written < 20 ? 'Say a little more about what you will build' : ''
  if (sent)
    return (
      <Door title="Request received" text={<>We review it and email a code to <b className="font-semibold text-fg">{f.email}</b> once it's approved.</>} step={1}>
        <h2 className="font-display text-3xl font-semibold tracking-tight">While you wait</h2>
        <p className="mt-2 text-lg text-dim">Make your Klyro account now. You sign in to the console with it.</p>
        <div className="mt-8 grid gap-3 sm:grid-cols-2">
          <Link to="/console" className="inline-flex h-14 items-center justify-center rounded-full bg-acid px-6 font-semibold text-on-acid hover:bg-acid-hi">Make my account</Link>
          <Link to="/docs" className="inline-flex h-14 items-center justify-center rounded-full border border-line-strong px-6 font-medium hover:border-fg">Read the docs</Link>
        </div>
      </Door>
    )
  return (
    <Door title="Build with Klyro" text="Take naira, USDC and coins from other networks. Pay out to any Nigerian bank. Tell us what you are making and we email you an invite." step={0}>
      <form
        className="space-y-7"
        onSubmit={(e) => {
          e.preventDefault()
          if (!missing && !busy) submit()
        }}
      >
        <h2 className="font-display text-3xl font-semibold tracking-tight">Request access</h2>
        <fieldset>
          <legend className="mb-3 font-medium">What do you need?</legend>
          <div className="grid gap-2">
            {PRODUCTS.map((x) => {
              const on = picked.includes(x.id)
              return (
                <button key={x.id} type="button" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((y) => y !== x.id) : [...picked, x.id])} className={cx('flex items-center gap-4 rounded-2xl border-2 p-4 text-left transition-colors', on ? 'border-acid bg-panel' : 'border-line hover:border-line-strong')}>
                  <x.icon className="size-6 shrink-0" strokeWidth={1.7} />
                  <span className="min-w-0 flex-1"><span className="block font-semibold">{x.short}</span><span className="block text-sm text-dim">{x.text}</span></span>
                  <span aria-hidden className={cx('grid size-6 shrink-0 place-items-center rounded-lg border-2', on ? 'border-acid bg-acid text-on-acid' : 'border-line-strong')}>{on && <Check className="size-4" strokeWidth={3} />}</span>
                </button>
              )
            })}
          </div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your name" value={f.name} onChange={set('name')} autoComplete="name" />
          <Field label="Company or app" value={f.company} onChange={set('company')} autoComplete="organization" />
          <Field label="Work email" type="email" value={f.email} onChange={set('email')} autoComplete="email" />
          <Field label="Website (optional)" placeholder="https://" inputMode="url" value={f.website} onChange={set('website')} />
        </div>
        <label className="block">
          <span className="micro mb-1.5 block">What will you build?</span>
          <textarea value={f.useCase} onChange={set('useCase')} rows={4} maxLength={1900} placeholder="Our users buy game credits with naira, and we pay winnings to their bank accounts." className="w-full resize-y rounded-xl border border-line-strong bg-ink px-3.5 py-3 text-[15px] placeholder:text-faint focus:border-acid-ink focus:outline-none" />
        </label>
        <fieldset>
          <legend className="mb-3 font-medium">Payments a month (optional)</legend>
          <div className="flex flex-wrap gap-2">
            {VOLUMES.map((v) => (
              <button key={v} type="button" aria-pressed={f.volume === v} onClick={() => setF({ ...f, volume: f.volume === v ? '' : v })} className={cx('h-11 rounded-full px-4 text-[15px] transition-colors', f.volume === v ? 'bg-fg font-medium text-ink' : 'bg-raise hover:bg-line-strong')}>{v}</button>
            ))}
          </div>
        </fieldset>
        <ErrorToast message={err} title="Could not send" />
        <div>
          <Button type="submit" variant="primary" className="h-14 w-full text-base!" why={missing} disabled={busy}>{busy ? <Busy>Sending…</Busy> : 'Request access'}</Button>
          <p className="mt-3 text-center text-sm text-dim">We only use this to review your request.</p>
        </div>
        <p className="border-t border-line pt-6 text-dim">Have an invite code? <Link to="/console?signin" className="font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg">Sign in and enter it</Link></p>
      </form>
    </Door>
  )
}
