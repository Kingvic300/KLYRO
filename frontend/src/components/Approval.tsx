import { useEffect, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, ArrowRight, Ban, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { blocked, type Plan } from '../lib/plan'
import { planMessage } from '../lib/plan'
import { explainPasskeyError, signCountOf, signWithPasskey, verifyAssertion, type Check } from '../lib/passkey'
import { toast } from './Toast'
import { PinField } from './PinField'
import { getState, setState, uid } from '../lib/store'
import { KlyroApiError } from '@klyro/sdk'
import { ensureSession, me, relayReady, signAction, submit, vaultFeeFor, waitFor, type Job } from '../lib/backend'

function bumpCount(count: number) {
  setState((s) => (s.account ? { ...s, account: { ...s.account, passkey: { ...s.account.passkey, signCount: count } } } : s))
}
/** Updates the activity entry the plan just logged. */
function markLatest(p: { status: 'confirmed' | 'queued'; signature?: string }) {
  setState((s) => (s.activity.length ? { ...s, activity: [{ ...s.activity[0], ...p }, ...s.activity.slice(1)] } : s))
}
import { short, toB58 } from '../lib/bytes'
import { Core } from './Core'
import { Button, cx } from './ui'

let current: Plan | null = null
let onDone: ((ok: boolean) => void) | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

/** Open the approval sheet. Resolves true once signed and applied. */
export function approve(plan: Plan): Promise<boolean> {
  current = plan
  emit()
  return new Promise((res) => (onDone = res))
}

function close(ok: boolean) {
  current = null
  emit()
  onDone?.(ok)
  onDone = null
}

type Phase = 'review' | 'sign' | 'verify' | 'done' | 'error'

export function ApprovalHost() {
  const plan = useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => subs.delete(f)
    },
    () => current,
  )
  return <AnimatePresence>{plan && <Sheet key={plan.id} plan={plan} />}</AnimatePresence>
}

function Sheet({ plan }: { plan: Plan }) {
  const [phase, setPhase] = useState<Phase>('review')
  const [checks, setChecks] = useState<Check[]>([])
  const [shown, setShown] = useState(0)
  const [error, setError] = useState('')
  const [sig, setSig] = useState('')
  const [relay, setRelay] = useState<{ state: string; job?: Job } | null>(null)
  const isBlocked = blocked(plan)
  const [pin, setPin] = useState('')
  const usesPin = getState().account?.passkey.kind === 'browser'

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && phase !== 'sign' && close(phase === 'done')
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [phase])

  useEffect(() => {
    if (phase !== 'verify' || shown >= checks.length) return
    const t = setTimeout(() => setShown((n) => n + 1), 160)
    return () => clearTimeout(t)
  }, [phase, shown, checks.length])

  useEffect(() => {
    if (phase === 'verify' && checks.length && shown === checks.length) {
      const ok = checks.every((c) => c.ok)
      const t = setTimeout(() => setPhase(ok ? 'done' : 'error'), 350)
      if (!ok) {
        setError('One or more checks failed. The program would reject this transaction.')
        toast.error('Verification failed', 'The program would reject this signature.')
      } else if (!plan.action) {
        toast.info(`${plan.title}: signed on this device`, 'This action has no on-chain instruction yet, so nothing was executed.')
      }
      return () => clearTimeout(t)
    }
  }, [phase, shown, checks, plan.title, plan.action])

  async function run() {
    const acct = getState().account
    if (!acct) return
    setPhase('sign')
    setError('')
    setRelay(null)
    try {
      const live = !!plan.action && (await relayReady())
      if (live) {
        // Real path: sign the exact KLYRO_V1 message, check it locally, relay it, wait for the chain.
        await ensureSession(acct.passkey, pin)
        const m = await me()
        const action = plan.action!(m)
        const signed = await signAction(acct.passkey, pin, action, { newCredentialId: plan.newCredentialId, vaultFee: vaultFeeFor(m, action) })
        const res = await verifyAssertion(acct.passkey, signed.assertion)
        setSig(toB58(signed.assertion.signatureRaw))
        setChecks(res)
        setShown(0)
        setPhase('verify')
        if (!res.every((c) => c.ok)) return
        bumpCount(signCountOf(signed.assertion))
        setRelay({ state: 'sending' })
        const out = await submit(signed)
        if ('queued' in out) {
          setRelay({ state: 'queued' })
          plan.apply()
          markLatest({ status: 'queued' })
          return
        }
        const job = await waitFor(out.id, (j) => setRelay({ state: j.status, job: j }))
        setRelay({ state: job.status, job })
        if (job.status === 'confirmed') {
          plan.apply()
          markLatest({ status: 'confirmed', signature: job.signature ?? undefined })
          toast.success(`${plan.title}: confirmed`, job.feeLamports ? `Network fee ${job.feeLamports} lamports, paid by the paymaster.` : undefined)
        } else if (job.status === 'failed') {
          setError(job.error ?? 'The transaction failed.')
          toast.error('Not executed', job.error ?? undefined)
        }
        return
      }
      // No program instruction (or no server): signed on this device only, nothing executes.
      const msg = planMessage(plan, acct, uid())
      const a = await signWithPasskey(acct.passkey, msg, pin)
      const res = await verifyAssertion(acct.passkey, a)
      setSig(toB58(a.signatureRaw))
      setChecks(res)
      setShown(0)
      setPhase('verify')
      if (res.every((c) => c.ok)) {
        bumpCount(signCountOf(a))
        plan.apply()
      }
    } catch (e) {
      if (e instanceof KlyroApiError) {
        setError(e.message)
        toast.error('Refused', e.message)
        setPhase('error')
        return
      }
      const x = explainPasskeyError(e)
      setError(x.title)
      toast.error(x.title, x.body)
      setPhase('error')
    }
  }

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink/70 backdrop-blur-md sm:items-center sm:p-6"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => e.target === e.currentTarget && phase !== 'sign' && close(phase === 'done')}
    >
      <motion.div
        role="dialog"
        aria-modal
        aria-label={plan.title}
        initial={{ y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 20, opacity: 0 }}
        transition={{ type: 'spring', damping: 30, stiffness: 320 }}
        className="card flex max-h-[92dvh] w-full max-w-xl flex-col rounded-b-none sm:rounded-[24px]"
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <span className="micro">
            {phase === 'review' ? 'Review' : phase === 'sign' ? 'Awaiting passkey' : phase === 'verify' ? 'Verifying' : phase === 'done' ? 'Signed' : 'Rejected'}
          </span>
          <button className="text-dim hover:text-fg disabled:opacity-30" disabled={phase === 'sign'} onClick={() => close(phase === 'done')} aria-label="Close">
            <X className="size-4" />
          </button>
        </header>

        <div className="overflow-y-auto px-5 py-5">
          <div className="flex items-start gap-4">
            <Core mode={phase === 'sign' ? 'scan' : phase === 'done' ? 'ok' : phase === 'error' ? 'bad' : 'idle'} className="w-20 shrink-0 sm:w-24" />
            <div className="min-w-0 pt-1">
              <h2 className="font-display text-xl font-medium tracking-tight">{plan.title}</h2>
              <p className="mt-1 break-words text-sm text-dim">{plan.summary}</p>
              <p className="mt-2 font-mono text-xs text-dim">
                fee payer <span className={plan.feePayer.sponsored ? 'text-acid-ink' : 'text-fg'}>{plan.feePayer.label}</span>
                {plan.feePayer.sponsored && ' · 0 SOL to you'}
              </p>
            </div>
          </div>

          {phase === 'review' || phase === 'sign' ? (
            <>
              {plan.risks.length > 0 && (
                <ul className="mt-5 space-y-1.5">
                  {plan.risks.map((r, i) => (
                    <li
                      key={i}
                      className={cx(
                        'flex gap-2.5 rounded-xl px-3 py-2.5 text-sm',
                        r.level === 'block' && 'bg-bad/10 text-bad',
                        r.level === 'warn' && 'bg-warn/10 text-warn',
                        r.level === 'info' && 'bg-raise text-dim',
                      )}
                    >
                      {r.level === 'block' ? <Ban className="mt-0.5 size-4 shrink-0" /> : r.level === 'warn' ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <Info className="mt-0.5 size-4 shrink-0" />}
                      {r.text}
                    </li>
                  ))}
                </ul>
              )}

              <p className="micro mt-6 mb-2">Instructions · {plan.instructions.length}</p>
              <ol className="space-y-2">
                {plan.instructions.map((ix, i) => (
                  <li key={i} className="rounded-xl border border-line bg-ink p-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-mono text-[13px]">
                        <span className="text-faint">{String(i).padStart(2, '0')} </span>
                        {ix.programLabel}
                        <span className="text-acid-ink">::{ix.name}</span>
                      </span>
                      <span className="hidden font-mono text-[11px] text-faint sm:inline">{short(ix.program, 4)}</span>
                    </div>
                    {(ix.accounts.length > 0 || Object.keys(ix.data).length > 0) && (
                      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-[11.5px]">
                        {ix.accounts.map((a) => (
                          <div key={a.label + a.key} className="contents">
                            <dt className="text-faint">{a.label}{a.writable ? ' (w)' : ''}</dt>
                            <dd className="truncate text-dim">{short(a.key, 6)}</dd>
                          </div>
                        ))}
                        {Object.entries(ix.data).map(([k, v]) => (
                          <div key={k} className="contents">
                            <dt className="text-faint">{k}</dt>
                            <dd className="truncate text-fg">{String(v)}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <div className="mt-6">
              {error && phase === 'error' && (
                <p className="mb-4 flex gap-2 rounded-xl bg-bad/10 px-3 py-2.5 text-sm text-bad">
                  <XCircle className="mt-0.5 size-4 shrink-0" />
                  {error}
                </p>
              )}
              {checks.length > 0 && (
                <>
                  <p className="micro mb-2">On-chain verification, run locally</p>
                  <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                    {checks.map((c, i) => (
                      <motion.li
                        key={c.id}
                        initial={{ opacity: 0, x: -6 }}
                        animate={i < shown ? { opacity: 1, x: 0 } : { opacity: 0.15, x: 0 }}
                        className="flex items-center gap-3 px-3 py-2.5"
                      >
                        {c.ok ? <CheckCircle2 className="size-4 shrink-0 text-mint" /> : <XCircle className="size-4 shrink-0 text-bad" />}
                        <span className="w-40 shrink-0 text-sm">{c.label}</span>
                        <span className="truncate font-mono text-[11.5px] text-dim">{c.detail}</span>
                      </motion.li>
                    ))}
                  </ul>
                </>
              )}
              {phase === 'done' && sig && (
                <p className="mt-4 font-mono text-[11.5px] text-dim">
                  passkey sig <span className="text-fg">{short(sig, 10)}</span> ·{' '}
                  {!relay
                    ? 'signed on this device only, not executed'
                    : relay.state === 'confirmed'
                      ? <>confirmed on-chain · tx <span className="text-fg">{short(relay.job?.signature ?? '', 8)}</span></>
                      : relay.state === 'queued'
                        ? 'server unreachable: queued on this device, retried until it expires'
                        : relay.state === 'failed'
                          ? `not executed: ${relay.job?.error ?? 'failed'}`
                          : relay.job?.uncertain
                            ? 'submitted, outcome not yet known'
                            : `${relay.state}…`}
                </p>
              )}
            </div>
          )}
        </div>

        {usesPin && !isBlocked && (phase === 'review' || phase === 'error') && (
          <div className="border-t border-line px-5 pt-4">
            <PinField label="Wallet PIN" value={pin} onChange={setPin} autoFocus />
          </div>
        )}
        <footer className="flex flex-col-reverse gap-2 border-t border-line px-5 py-4 sm:flex-row sm:justify-end">
          {phase === 'done' ? (
            <Button variant="primary" onClick={() => close(true)}>
              Done
            </Button>
          ) : (
            <>
              <Button variant="quiet" disabled={phase === 'sign'} onClick={() => close(false)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={isBlocked || phase === 'sign' || phase === 'verify' || (usesPin && pin.length < 4)} onClick={run}>
                {phase === 'sign' ? 'Confirm on your device…' : phase === 'error' ? 'Try again' : isBlocked ? 'Blocked by policy' : usesPin ? 'Approve with PIN' : 'Approve with passkey'}
                {!isBlocked && phase === 'review' && <ArrowRight className="size-4" />}
              </Button>
            </>
          )}
        </footer>
      </motion.div>
    </motion.div>
  )
}
