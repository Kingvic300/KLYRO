/**
 * The review sheet for every Stellar action: what will change, what Klyro's checks found, who
 * pays the fee. Built from the server's simulation of the exact invocation, not from what the
 * page asked for. Blocked actions cannot be signed.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, ArrowUpRight, Ban, CheckCircle2, ExternalLink, Info, Loader2, ReceiptText, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { explainPasskeyError } from '../lib/passkey'
import { myAddress, myPasskey, short, signAndSubmit, stellar, StellarError, type FeeMode, type Prepared, type Risk, type Sent, type StellarAction } from '../lib/stellar'
import { Button, cx, Skeleton, SkeletonLines } from './ui'
import { toast } from './Toast'

interface Job {
  action: StellarAction
  requestId?: string
  feeMode?: FeeMode
  resolve: (r: Sent | null) => void
}
let job: Job | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

/** Prepares `action`, shows the review, signs with the passkey and submits. Resolves null if cancelled or refused. */
export function reviewStellar(action: StellarAction, opts: { requestId?: string; feeMode?: FeeMode } = {}): Promise<Sent | null> {
  return new Promise((resolve) => {
    job = { action, requestId: opts.requestId, feeMode: opts.feeMode, resolve }
    emit()
  })
}

export function StellarReviewHost() {
  const j = useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => job,
  )
  return <AnimatePresence>{j && <Sheet key={JSON.stringify(j.action)} job={j} />}</AnimatePresence>
}

const tone: Record<Risk['level'], { icon: typeof Info; cls: string }> = {
  block: { icon: Ban, cls: 'border-bad/40 bg-bad/10 text-bad' },
  warn: { icon: AlertTriangle, cls: 'border-warn/40 bg-warn/10 text-warn' },
  info: { icon: Info, cls: 'border-line bg-raise text-dim' },
}

function Sheet({ job: j }: { job: Job }) {
  const [p, setP] = useState<Prepared | null>(null)
  const [phase, setPhase] = useState<'loading' | 'review' | 'signing' | 'done' | 'error'>('loading')
  const [error, setError] = useState('')
  const [sent, setSent] = useState<Sent | null>(null)
  const [ack, setAck] = useState(false)

  const close = (r: Sent | null) => {
    job = null
    emit()
    j.resolve(r)
  }

  useEffect(() => {
    const address = myAddress()
    if (!address) {
      setError('Your wallet is still being set up. Try again in a moment.')
      setPhase('error')
      return
    }
    let live = true
    stellar
      .prepare(address, j.action, j.requestId, j.feeMode)
      .then((x) => live && (setP(x), setPhase('review')))
      .catch((e: StellarError) => live && (setError(e.message), setPhase('error')))
    return () => {
      live = false
    }
  }, [j])

  const warns = p?.preview.risks.filter((r) => r.level === 'warn') ?? []
  const needsAck = warns.length > 0 && !p?.blocked

  async function sign() {
    const rec = myPasskey()
    if (!p || !rec) return
    setPhase('signing')
    try {
      const r = await signAndSubmit(p, rec)
      setSent(r)
      setPhase('done')
      toast.success(`${p.preview.title}: confirmed`, 'Network fee paid by Klyro.')
    } catch (e) {
      const msg = e instanceof StellarError ? e.message : explainPasskeyError(e).title
      setError(msg)
      setPhase('error')
    }
  }

  const order = { block: 0, warn: 1, info: 2 }
  const risks = [...(p?.preview.risks ?? [])].sort((a, b) => order[a.level] - order[b.level])

  return (
    <motion.div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Review"
        className="card max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-b-none sm:rounded-b-[24px]"
        initial={{ y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 40, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 26 }}
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <span className="font-display text-[15px] font-semibold">{phase === 'done' ? 'Done' : 'Review'}</span>
          <button onClick={() => close(sent)} disabled={phase === 'signing'} className="grid size-8 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Close">
            <X className="size-4" />
          </button>
        </header>

        <div className="space-y-4 p-5">
          {phase === 'loading' && (
            <div role="status" aria-label="Checking the transaction against your rules" className="space-y-4 py-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-7 w-3/4" />
              <SkeletonLines lines={3} />
              <Skeleton className="h-12 w-full rounded-full" />
            </div>
          )}

          {p && phase !== 'loading' && (
            <>
              <div>
                <p className="micro">{p.preview.network === 'mainnet' ? 'Stellar' : 'Stellar testnet'}</p>
                <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">{p.preview.title}</h2>
                <p className="mt-2 text-sm leading-relaxed text-dim">{p.preview.summary}</p>
              </div>

              {p.preview.effects.length > 0 && (
                <div className="rounded-xl border border-line">
                  <p className="micro border-b border-line px-4 py-2">What changes in your account</p>
                  <ul className="divide-y divide-line">
                    {p.preview.effects.map((e, i) => (
                      <li key={i} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                        <span className="flex min-w-0 items-center gap-2 text-dim">
                          <ArrowUpRight className="size-3.5 shrink-0" /> to <span className="truncate font-mono text-fg">{short(e.counterparty)}</span>
                        </span>
                        <span className="font-mono text-bad">
                          {e.delta} {e.asset}
                        </span>
                      </li>
                    ))}
                    <li className="flex items-center justify-between px-4 py-2.5 text-sm">
                      <span className="text-dim">Network fee</span>
                      {p.preview.fee ? (
                        <span className="font-mono text-bad">
                          -{p.preview.fee.amount} {p.preview.fee.asset}
                        </span>
                      ) : (
                        <span className="font-mono text-mint">0 · paid by Klyro</span>
                      )}
                    </li>
                  </ul>
                </div>
              )}

              {p.preview.fee && (
                <p className="text-xs text-dim">
                  {p.preview.sponsored && p.preview.sponsored.used >= p.preview.sponsored.perDay
                    ? `Klyro paid the fee for your ${p.preview.sponsored.perDay} free transactions today, so this one's fee is paid in USDC. No XLM needed.`
                    : 'You chose to pay this fee in USDC. No XLM needed.'}{' '}
                  It goes to Klyro's fee account in the same transaction.
                </p>
              )}

              {risks.length > 0 && (
                <ul className="space-y-2">
                  {risks.map((r) => {
                    const T = tone[r.level]
                    return (
                      <li key={r.code} className={cx('flex gap-3 rounded-xl border px-3.5 py-3', T.cls)}>
                        <T.icon className="mt-0.5 size-4 shrink-0" />
                        <div>
                          <p className="text-sm font-medium">{r.title}</p>
                          <p className="mt-0.5 text-xs leading-relaxed opacity-90">{r.explain}</p>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}

              {phase === 'review' && !p.blocked && needsAck && (
                <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1 accent-[var(--k-accent)]" />
                  <span>I have read the warnings above and want to continue.</span>
                </label>
              )}
            </>
          )}

          {phase === 'done' && sent && (
            <div className="space-y-3">
              <p className="flex items-center gap-2 text-mint">
                <CheckCircle2 className="size-5" /> Confirmed in ledger {sent.ledger.toLocaleString()}
              </p>
              <div className="flex flex-wrap gap-2">
                <a href={sent.explorer} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm text-acid-ink hover:underline">
                  View on Stellar Expert <ExternalLink className="size-3.5" />
                </a>
                {p?.preview.kind === 'transfer' && (
                  <Link to={`/receipt/${sent.hash}`} onClick={() => close(sent)} className="inline-flex items-center gap-1.5 text-sm text-acid-ink hover:underline">
                    <ReceiptText className="size-3.5" /> Receipt
                  </Link>
                )}
              </div>
            </div>
          )}

          {phase === 'error' && <p className="rounded-xl border border-bad/40 bg-bad/10 px-3.5 py-3 text-sm text-bad">{error}</p>}
        </div>

        <footer className="flex gap-2 border-t border-line px-5 py-4">
          {phase === 'done' ? (
            <Button variant="primary" className="flex-1" onClick={() => close(sent)}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="quiet" onClick={() => close(null)} disabled={phase === 'signing'}>
                Cancel
              </Button>
              <Button variant="primary" className="flex-1" disabled={phase !== 'review' || !p || p.blocked || (needsAck && !ack)} onClick={sign}>
                {phase === 'signing' ? (
                  <>
                    <Loader2 className="size-4 animate-spin" /> Confirm with your passkey…
                  </>
                ) : p?.blocked ? (
                  'Blocked'
                ) : (
                  'Confirm with passkey'
                )}
              </Button>
            </>
          )}
        </footer>
      </motion.div>
    </motion.div>
  )
}
