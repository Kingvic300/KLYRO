/**
 * Klyro as a guardian of every account: an email, the code sent to it, then one approval. The first time an account
 * without it opens Home, this is a full screen, so it is part of making a wallet. Put off, it comes back as a card.
 * Only the owner's passkey can add a guardian, so it can never be done without them.
 */
import { Busy } from './Spin'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { ShieldCheck, X } from 'lucide-react'
import { emailRecovery } from '../lib/recoveryCode'
import { ensureSignedIn, myAddress, stellarEmail } from '../lib/stellar'
import { addKlyroGuardian } from './EmailRecovery'
import { useStellarState } from './StellarGate'
import { reviewStellar } from './StellarReview'
import { toast } from './Toast'
import { Button, Field, Panel, cx } from './ui'

/** Recommended, never required: Not now puts it away for a week. */
const LATER = 'klyro.guardian.later'
const WEEK = 7 * 86_400_000
const putAway = () => Date.now() - Number(localStorage.getItem(LATER) ?? 0) < WEEK
/** The full screen was answered for this wallet, on this device. */
const ANSWERED = (wallet: string) => `klyro.guardian.answered.${wallet}`

/** `show`: a full screen the first time, a card after that, or nothing. Null until it is known. */
export function useKlyroGuardian() {
  const { address, state, reload } = useStellarState()
  const nav = useNavigate()
  const [guardian, setGuardian] = useState<string | null | undefined>(undefined)
  const [step, setStep] = useState<'ask' | 'email' | 'code'>('ask')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [, redraw] = useState(0)
  useEffect(() => {
    emailRecovery.on().then((x) => setGuardian(x.enabled ? (x.guardian ?? null) : null), () => setGuardian(null))
  }, [])
  const cfg = state?.recoveryConfig
  // The contract takes 7 guardians at most. A recovery under way is left alone: changing guardians would cancel it.
  const needed = !!state && !!guardian && !state.recovery && !cfg?.guardians.includes(guardian) && (cfg?.guardians.length ?? 0) < 7
  const show = !state || guardian === undefined ? null : !needed ? 'nothing' : address && !localStorage.getItem(ANSWERED(address)) ? 'screen' : putAway() ? 'nothing' : 'card'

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
    if (address) localStorage.setItem(ANSWERED(address), '1')
    toast.success('Klyro now guards your account', 'Next: protect your other networks too.')
    reload()
    nav('/app/security/recovery')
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
    if (address) localStorage.setItem(ANSWERED(address), '1')
    setStep('ask')
    redraw((n) => n + 1)
  }
  const wait = cfg?.guardians.length ? Math.max(cfg.threshold === 1 ? 48 : 0, Math.round(cfg.timelockSecs / 3600)) : 48

  return { show, cfg, wait, step, setStep, email, setEmail, code, setCode, busy, begin, send, verify, later } as const
}
type Guardian = ReturnType<typeof useKlyroGuardian>

/** What it does, and the step the person is on. */
function Steps({ g, wide }: { g: Guardian; wide?: boolean }) {
  const { cfg, wait, step, setStep, email, setEmail, code, setCode, busy, begin, send, verify, later } = g
  const width = wide ? '' : 'sm:max-w-sm'
  return (
    <>
      <div className="space-y-2 text-sm">
        <p className="text-dim">
          Add Klyro as a guardian. If you lose your device, a code sent to your email {cfg && cfg.guardians.length && cfg.threshold > 1 ? `counts as 1 of the ${cfg.threshold} approvals you need` : 'starts moving your Klyro account on Stellar to a new one'}. There is a {wait} hour wait, and you can cancel in that time.
        </p>
        <p className="text-dim">Someone who gets into your email could start this too, so keep alerts on. This covers your Klyro account on Stellar. Your other networks take one more step, in Security, Recovery.</p>
      </div>
      {step === 'ask' && (
        <div className={wide ? 'space-y-2' : 'flex flex-wrap gap-2'}>
          <Button variant="primary" className={wide ? 'h-12 w-full' : ''} disabled={busy} onClick={begin}>{busy ? <Busy>Working…</Busy> : 'Add Klyro as a guardian'}</Button>
          {!wide && <Button disabled={busy} onClick={later}>Not now</Button>}
        </div>
      )}
      {step === 'email' && (
        <form className={cx('space-y-3', width)} onSubmit={(e) => (e.preventDefault(), void send())}>
          <Field label="Your email" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" variant="primary" className="w-full" disabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())}>{busy ? <Busy>Sending…</Busy> : 'Send me a code'}</Button>
        </form>
      )}
      {step === 'code' && (
        <form className={cx('space-y-3', width)} onSubmit={(e) => (e.preventDefault(), void verify())}>
          <Field label={`Code sent to ${email.trim()}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <Button type="submit" variant="primary" className="w-full" disabled={busy || code.length !== 6}>{busy ? <Busy>Checking…</Busy> : 'Confirm and add Klyro'}</Button>
          <button type="button" disabled={busy} onClick={() => setStep('email')} className="text-sm text-dim underline underline-offset-4 hover:text-fg">Use another email or send a new code</button>
        </form>
      )}
    </>
  )
}

/** Shown in place of Home until it is answered. */
export function KlyroGuardianScreen({ g }: { g: Guardian }) {
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Protect your account" className="fixed inset-0 z-[45] overflow-y-auto bg-ink">
      <div className="grid min-h-full place-items-center px-5 py-10">
        <div className="w-full max-w-sm space-y-6">
          <div className="space-y-3 text-center">
            <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-acid/15 text-acid">
              <ShieldCheck className="size-7" />
            </span>
            <h1 className="font-display text-2xl font-semibold">Lose your phone, keep your money</h1>
          </div>
          <Steps g={g} wide />
          <Button variant="quiet" className="h-10 w-full" disabled={g.busy} onClick={g.later}>Not now</Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function KlyroGuardianCard({ g }: { g: Guardian }) {
  return (
    <Panel
      className="lg:col-span-3"
      label="Protect your account"
      aside={
        <button type="button" onClick={g.later} className="grid size-6 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Not now">
          <X className="size-3.5" />
        </button>
      }
    >
      <div className="space-y-4 p-5">
        <p className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="size-5 shrink-0 text-acid-ink" /> Lose your phone, keep your money</p>
        <Steps g={g} />
      </div>
    </Panel>
  )
}
