/** Home's card asking every account to add Klyro as a guardian: an email, the code sent to it, then one approval. */
import { Busy } from './Spin'
import { useEffect, useState } from 'react'
import { ShieldCheck, X } from 'lucide-react'
import { emailRecovery } from '../lib/recoveryCode'
import { ensureSignedIn, myAddress, stellarEmail } from '../lib/stellar'
import { addKlyroGuardian } from './EmailRecovery'
import { useStellarState } from './StellarGate'
import { reviewStellar } from './StellarReview'
import { toast } from './Toast'
import { Button, Field, Panel } from './ui'

/** Recommended, never required: Not now puts it away for a week. */
const LATER = 'klyro.guardian.later'
const WEEK = 7 * 86_400_000
const putAway = () => Date.now() - Number(localStorage.getItem(LATER) ?? 0) < WEEK

export function KlyroGuardianCard() {
  const { state, reload } = useStellarState()
  const [guardian, setGuardian] = useState<string | null>(null)
  const [hidden, setHidden] = useState(putAway)
  const [step, setStep] = useState<'ask' | 'email' | 'code'>('ask')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    emailRecovery.on().then((x) => setGuardian(x.enabled ? (x.guardian ?? null) : null), () => {})
  }, [])
  const cfg = state?.recoveryConfig
  // The contract takes 7 guardians at most. A recovery under way is left alone: changing guardians would cancel it.
  if (!state || !guardian || hidden || state.recovery || cfg?.guardians.includes(guardian) || (cfg?.guardians.length ?? 0) >= 7) return null

  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    try {
      await f()
    } catch (e) {
      toast.error('Not added yet', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const approve = async () => {
    const sent = await addKlyroGuardian((a, starknetForm) => reviewStellar(a, starknetForm ? { everywhere: starknetForm } : {}), cfg ?? null)
    if (!sent) return
    toast.success('Klyro now guards your account', 'Next: open Security, Recovery to protect your other networks too.')
    reload()
  }
  const begin = () =>
    run(async () => {
      await ensureSignedIn()
      const s = await emailRecovery.state(myAddress()!)
      if (s.enabled && s.verifiedEmail) await approve()
      else setStep('email')
    })
  const send = () =>
    run(async () => {
      await stellarEmail.start(myAddress()!, email.trim())
      setCode('')
      setStep('code')
    })
  const verify = () =>
    run(async () => {
      await stellarEmail.verify(myAddress()!, code)
      // A closed approval comes back here with the email already verified.
      setStep('ask')
      await approve()
    })
  const later = () => {
    localStorage.setItem(LATER, String(Date.now()))
    setHidden(true)
  }
  const wait = cfg?.guardians.length ? Math.max(cfg.threshold === 1 ? 48 : 0, Math.round(cfg.timelockSecs / 3600)) : 48

  return (
    <Panel
      className="lg:col-span-3"
      label="Protect your account"
      aside={
        <button type="button" onClick={later} className="grid size-6 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Not now">
          <X className="size-3.5" />
        </button>
      }
    >
      <div className="space-y-4 p-5">
        <div className="flex gap-3">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-acid-ink" />
          <div className="space-y-1 text-sm">
            <p className="font-semibold">Lose your phone, keep your money</p>
            <p className="text-dim">
              Add Klyro as a guardian. If you lose your device, a code sent to your email {cfg && cfg.guardians.length && cfg.threshold > 1 ? `counts as 1 of the ${cfg.threshold} approvals you need` : 'starts moving your Klyro account on Stellar to a new one'}. There is a {wait} hour wait, and you can cancel in that time.
            </p>
            <p className="text-dim">Someone who gets into your email could start this too, so keep alerts on. This covers your Klyro account on Stellar. Your other networks take one more step, in Security, Recovery.</p>
          </div>
        </div>
        {step === 'ask' && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={begin}>{busy ? <Busy>Working…</Busy> : 'Add Klyro as a guardian'}</Button>
            <Button disabled={busy} onClick={later}>Not now</Button>
          </div>
        )}
        {step === 'email' && (
          <form className="space-y-3 sm:max-w-sm" onSubmit={(e) => (e.preventDefault(), void send())}>
            <Field label="Your email" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button type="submit" variant="primary" className="w-full" disabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())}>{busy ? <Busy>Sending…</Busy> : 'Send me a code'}</Button>
          </form>
        )}
        {step === 'code' && (
          <form className="space-y-3 sm:max-w-sm" onSubmit={(e) => (e.preventDefault(), void verify())}>
            <Field label={`Code sent to ${email.trim()}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            <Button type="submit" variant="primary" className="w-full" disabled={busy || code.length !== 6}>{busy ? <Busy>Checking…</Busy> : 'Confirm and add Klyro'}</Button>
            <button type="button" disabled={busy} onClick={() => setStep('email')} className="text-sm text-dim underline underline-offset-4 hover:text-fg">Use another email or send a new code</button>
          </form>
        )}
      </div>
    </Panel>
  )
}
