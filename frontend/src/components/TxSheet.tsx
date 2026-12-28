import { Busy } from './Spin'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useBackToClose } from '../lib/backToClose'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, Banknote, Check, CheckCircle2, Clock, ExternalLink, Flag, Repeat, Share2, Undo2, X, Heart } from 'lucide-react'
import { Amount, Avatar } from './Pro'
import { Button, CopyText, Skeleton, cx } from './ui'
import { toast } from './Toast'
import { NetworkLogo } from './TokenLogo'
import { useStellarConfig } from './StellarGate'
import { arrivesText, myAddress, short, stellar, type Dispute, type DisputeReason } from '../lib/stellar'
import { txTransitionName } from '../lib/viewTransition'
import type { Row } from '../pages/app/StellarActivity'
import { payLink } from '../lib/payees'
import { savePaymentNote, usePaymentNotes } from '../lib/paymentNotes'

type Receipt = Awaited<ReturnType<typeof stellar.receipt>>

/**
 * One payment in full, without leaving the app: amount, who, status steps, fee, memo and what
 * to do with it (pay again, share, report). Slides up on phones, floats in the middle on desktop.
 */
export function TxSheet({ row, ngn, onClose }: { row: Row | null; ngn: number | null; onClose: () => void }) {
  useBackToClose(!!row, onClose)
  useEffect(() => {
    if (!row) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [row, onClose])
  return (
    <AnimatePresence>
      {row && (
        <>
          <motion.div key="bg" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-50 scrim" />
          <motion.div
            key="sheet"
            role="dialog"
            aria-modal
            aria-label={`Payment details: ${row.title}`}
            initial={{ y: '100%', opacity: 0.6 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: '100%', opacity: 0 }}
            transition={{ type: 'spring', stiffness: 340, damping: 34 }}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={(_, i) => i.offset.y > 100 && onClose()}
            className="glass glass-thick fixed! inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto rounded-b-none rounded-t-[28px] p-5 pb-8 sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[min(36rem,calc(100vw-3rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[28px] sm:p-8"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line-strong sm:hidden" />
            <button onClick={onClose} className="absolute top-4 right-4 grid size-9 place-items-center rounded-full bg-raise" aria-label="Close">
              <X className="size-4" />
            </button>
            <Body row={row} ngn={ngn} />
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}

function Body({ row, ngn }: { row: Row; ngn: number | null }) {
  const [r, setR] = useState<Receipt | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    // Another network's transaction has no Klyro receipt: it is checked on that network.
    if (!row.tx || row.network) return
    let live = true
    stellar.receipt(row.tx).then(
      (x) => live && setR(x),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [row.tx, row.network])
  // A refund or a swap has no public receipt, but anyone can still check it on the network.
  const cfg = useStellarConfig()
  const explorer = row.explorer ?? r?.explorer ?? (failed && cfg && /^[0-9a-f]{64}$/.test(row.tx ?? '') ? `https://stellar.expert/explorer/${cfg.network === 'mainnet' ? 'public' : 'testnet'}/tx/${row.tx}` : null)
  const memo = r?.title && r.title !== row.title ? r.title : null
  const stepsRef = useRef<HTMLOListElement>(null)
  // The status line builds itself: each dot lands, the line runs to the next, and a step still waiting breathes.
  useGSAP(
    () => {
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const dots = gsap.utils.toArray<HTMLElement>('[data-dot]', stepsRef.current)
        const lines = gsap.utils.toArray<HTMLElement>('[data-line]', stepsRef.current)
        const tl = gsap.timeline({ defaults: { ease: 'power3.out' } })
        dots.forEach((d, i) => {
          if (i > 0) tl.fromTo(lines[i - 1]!, { scaleX: 0, transformOrigin: 'left center' }, { scaleX: 1, duration: 0.35, ease: 'power2.inOut' }, i * 0.3 - 0.05)
          tl.fromTo(d, { scale: 0 }, { scale: 1, duration: 0.5, ease: 'back.out(3)' }, i * 0.3)
        })
        const waiting = dots.find((d) => d.className.includes('border-2'))
        if (waiting) gsap.to(waiting, { scale: 1.18, duration: 0.7, repeat: -1, yoyo: true, ease: 'sine.inOut', delay: dots.length * 0.3 })
      })
    },
    { scope: stepsRef, dependencies: [row.status], revertOnUpdate: true },
  )
  const steps = row.missed ? (['Naira arrived', `${row.missed} could not be delivered`, 'USDC in your balance'] as const) : row.status === 'failed' ? (['Sent to the network', 'Failed'] as const) : (['Signed', 'Sent to the network', row.status === 'pending' ? 'Waiting for confirmation' : 'Confirmed'] as const)
  const reached = row.status === 'pending' ? 2 : steps.length
  // Money a person sent you: the Pay screen with them and the same amount filled in. Never for
  // naira buys, Klyro refunds or look-alike senders (address poisoning).
  const backTo =
    row.dir === 'in' && row.kind === 'transfer' && row.status === 'confirmed' && row.party && !row.naira && !row.refund && !row.lookalikeOf
      ? payLink({ to: row.party, amount: row.amount, unit: row.asset as Parameters<typeof payLink>[0]['unit'] })
      : undefined
  const share = async () => {
    // Only payments have a public receipt; bills, swaps and deposits have none.
    const url = r ? `${location.origin}/receipt/${row.tx}` : ''
    const text = `Klyro: ${row.title}${url ? ` ${url}` : ''}`
    try {
      if (navigator.share) await navigator.share({ title: 'Klyro payment', text, url: url || undefined })
      else (await navigator.clipboard.writeText(text), toast.success('Copied', 'Paste it anywhere to share.'))
    } catch {
      /* closed the share sheet */
    }
  }
  const [reporting, setReporting] = useState(false)
  // This payment's dispute, if there is one: shown instead of the Report button.
  const [dispute, setDispute] = useState<Dispute | null>(null)
  const me = myAddress()
  useEffect(() => {
    if (!row.tx || !me || row.network) return
    let live = true
    stellar.disputes(me).then((d) => live && setDispute(d.items.find((x) => x.txHash === row.tx!.toLowerCase()) ?? null), () => {})
    return () => {
      live = false
    }
  }, [row.tx, row.network, me])
  if (reporting && row.tx && me)
    return (
      <DisputeForm
        txHash={row.tx}
        address={me}
        onBack={() => setReporting(false)}
        onDone={(d) => (setDispute(d), setReporting(false))}
      />
    )
  return (
    <div className="space-y-5">
      <div className="flex flex-col items-center pt-2 text-center">
        <span style={row.tx ? { viewTransitionName: txTransitionName(row.tx) } : undefined}>
          {row.naira ? (
            <span className="grid size-14 place-items-center rounded-full bg-raise text-dim">
              <Banknote className="size-6" />
            </span>
          ) : (
            <Avatar seed={row.party ?? row.name} name={row.name} size={56} />
          )}
        </span>
        <p className="mt-3 text-sm text-dim">
          {row.naira ? 'Bought with naira' : row.refund === 'back' ? '' : row.dir === 'in' ? 'From ' : 'To '}
          {row.naira ? null : row.party && row.kind !== 'deposit' && /^G[A-Z2-7]{55}$/.test(row.party) ? (
            <Link to={`/app/people/${row.party}`} className="font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg">
              {row.name}
            </Link>
          ) : (
            row.name
          )}
        </p>
        <Amount ngn={ngn} dir={row.dir} size="lg" align="center" className="mt-1" sub={row.amount && row.asset ? `${row.amount} ${row.asset}` : undefined} />
        <p className="mt-1 text-xs text-dim">{new Date(row.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>
      </div>

      <ol ref={stepsRef} className="flex items-start" aria-label="Status">
        {steps.map((s, i) => {
          const done = i < reached
          const bad = s === 'Failed'
          return (
            <li key={s} data-step className="relative flex flex-1 flex-col items-center text-center">
              {i > 0 && <span aria-hidden data-line className={cx('absolute top-3 right-1/2 h-0.5 w-full -translate-y-1/2', done ? (bad ? 'bg-bad' : 'bg-mint') : 'bg-line-strong')} />}
              <span data-dot className={cx('relative grid size-6 place-items-center rounded-full', bad ? 'bg-bad text-white' : done ? 'bg-mint text-white' : 'border-2 border-line-strong bg-panel')}>
                {bad ? <X className="size-3.5" strokeWidth={3} /> : done ? <Check className="size-3.5" strokeWidth={3} /> : null}
              </span>
              <span className={cx('mt-1.5 px-1 text-xs leading-tight', done ? 'text-fg' : 'text-dim')}>{s}</span>
            </li>
          )
        })}
      </ol>

      {row.missed && (
        <p className="rounded-2xl bg-raise px-4 py-3 text-sm">
          Klyro could not deliver the {row.missed}, so all {row.amount} USDC, fees included, is in your Stellar balance. To get {row.missed} with it, use{' '}
          <Link to="/app/swap" className="font-medium underline underline-offset-4">Swap</Link>.
        </p>
      )}

      {row.status === 'pending' && <NotKnownYet row={row} />}

      <YourReference id={row.id} />

      {row.lookalikeOf && (
        <div role="alert" className="mb-4 rounded-2xl border border-bad/40 bg-bad/10 p-4 text-sm">
          <p className="font-medium text-bad">Don’t copy this address</p>
          <p className="mt-1 text-dim">
            It starts and ends like <span className="font-mono text-xs break-all text-fg">{row.lookalikeOf}</span>, which you’ve paid before, but the middle is different. Scammers send a tiny amount from an address like this so you copy it by mistake. Klyro will refuse to send to it.
          </p>
        </div>
      )}
      <dl className="divide-y divide-line rounded-2xl border border-line text-sm">
        {memo && <Line k="Note">{memo}</Line>}
        <Line k="Type">{row.refund === 'back' ? 'Refund' : row.refund === 'sent' ? 'Payment, refunded' : row.dir === 'in' ? 'Money in' : row.kind === 'bill' ? 'Bill' : row.kind === 'cashout' ? 'Cash out to bank' : row.kind === 'bridge' ? 'Sent to another chain' : 'Payment'}</Line>
        {row.party &&
          (row.lookalikeOf ? (
            <Line k={row.dir === 'in' ? 'From' : 'To'}>
              <span className="font-mono text-xs break-all text-bad">{row.party}</span>
            </Line>
          ) : (
            <Whole k={row.naira ? 'Goes to' : row.dir === 'in' ? 'From' : 'To'} value={row.party} />
          ))}
        {row.refundOf && (
          <Line k="Refund of">
            <CopyText value={row.refundOf} display={short(row.refundOf)} />
          </Line>
        )}
        {r?.arrives && r.arrives.state !== 'returned' && <Line k={r.arrives.state === 'arrived' ? 'They got' : 'They get'}>{arrivesText(r.arrives)}</Line>}
        {row.network && (
          <Line k="Network">
            <span className="flex items-center gap-1.5">
              <NetworkLogo network={row.network} className="size-4" /> {row.network}
            </span>
          </Line>
        )}
        {row.tx && !row.network && <Line k="Fee">{r ? (r.feePaidBy ? `Paid by ${r.feePaidBy}` : '—') : failed ? '—' : <Skeleton className="h-4 w-24" />}</Line>}
        {row.tx && <Whole k="Transaction ID" value={row.tx} />}
      </dl>

      {/* Like a bank app's receipt: the main action is sending the same again, or sending it back. */}
      {(backTo || row.again) && (
        <Link to={(backTo ?? row.again)!} className="block">
          <Button variant="primary" className="h-12 w-full text-[15px]">
            {backTo ? <Undo2 className="size-4" /> : <Repeat className="size-4" />}
            {backTo ? 'Send back' : 'Send again'}
          </Button>
        </Link>
      )}
      <div className={cx('grid gap-2', backTo ? 'grid-cols-3' : row.network ? 'grid-cols-1' : 'grid-cols-2')}>
        {backTo && (
          <Action
            icon={<Heart className="size-4" />}
            label="Say thanks"
            onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(`Thank you! I got the ${row.amount ? `${+Number(row.amount).toFixed(2)} ${row.asset}` : 'money'} you sent on Klyro.`)}`, '_blank', 'noopener')}
          />
        )}
        <Action icon={<Share2 className="size-4" />} label="Share" onClick={share} />
        {!row.network && <Action icon={<Flag className="size-4" />} label={dispute?.status === 'open' ? 'Reported' : 'Report'} onClick={() => setReporting(true)} disabled={!row.tx || !me || dispute?.status === 'open'} />}
      </div>
      {dispute && <DisputeStatus d={dispute} />}
      {row.tx && (
        <div className="flex gap-2">
          {r && (
            <Link to={`/receipt/${row.tx}`} viewTransition className="flex-1">
              <Button className="w-full">Full receipt</Button>
            </Link>
          )}
          {explorer && (
            <a href={explorer} target="_blank" rel="noreferrer" className="flex-1">
              <Button className="w-full">
                Verify <ExternalLink className="size-3.5" />
              </Button>
            </a>
          )}
        </div>
      )}
    </div>
  )
}

/** An address or ID in full, under its name, to read or copy. */
function Whole({ k, value }: { k: string; value: string }) {
  return (
    <div className="px-4 py-2.5">
      <dt className="text-dim">{k}</dt>
      <dd className="mt-1">
        <CopyText value={value} className="w-full justify-between text-left [&>span:first-child]:break-all [&>span:first-child]:whitespace-normal" />
      </dd>
    </div>
  )
}

function Line({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <dt className="text-dim">{k}</dt>
      <dd className="min-w-0 truncate text-right">{children}</dd>
    </div>
  )
}

function Action({ icon, label, onClick, disabled, to }: { icon: ReactNode; label: string; onClick?: () => void; disabled?: boolean; to?: string }) {
  const cls = 'flex flex-col items-center gap-1.5 rounded-2xl bg-raise py-3 text-xs font-medium transition-colors hover:bg-line disabled:opacity-40'
  if (to && !disabled)
    return (
      <Link to={to} className={cls}>
        {icon}
        {label}
      </Link>
    )
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={cls}>
      {icon}
      {label}
    </button>
  )
}

const REASONS: { value: DisputeReason; label: string }[] = [
  { value: 'not_received', label: 'The other person did not get it' },
  { value: 'wrong_amount', label: 'The amount is wrong' },
  { value: 'wrong_recipient', label: 'It went to the wrong person' },
  { value: 'refund_missing', label: 'I was promised a refund' },
  { value: 'not_me', label: "I didn't make this payment" },
  { value: 'other', label: 'Something else' },
]

/** Tell Klyro a payment went wrong. Klyro answers at once when it already knows; otherwise staff do. */
function DisputeForm({ txHash, address, onBack, onDone }: { txHash: string; address: string; onBack: () => void; onDone: (d: Dispute) => void }) {
  const [reason, setReason] = useState<DisputeReason | null>(null)
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (!reason) return
    setBusy(true)
    try {
      const { dispute } = await stellar.dispute(address, { txHash, reason, details: details.trim() || undefined })
      if (dispute.status === 'resolved') toast.success('Already sorted', dispute.answer ?? '')
      else toast.success('Reported', "Klyro will look into it. Open this payment again to see the answer.")
      onDone(dispute)
    } catch (e) {
      toast.error('Could not report it', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-dim hover:text-fg">
        <ArrowLeft className="size-4" /> Back
      </button>
      <div>
        <h2 className="font-display text-lg font-semibold">What went wrong?</h2>
        <p className="mt-1 text-sm text-dim">If the money was already sent back to you, you'll see it right away.</p>
      </div>
      {reason === 'not_me' && (
        <p className="rounded-xl border border-bad/30 bg-bad/10 px-3.5 py-3 text-sm text-bad">If someone else can use your account, lock it now from Settings, then report this.</p>
      )}
      <div role="radiogroup" aria-label="Reason" className="space-y-1.5">
        {REASONS.map((r) => (
          <button
            key={r.value}
            role="radio"
            aria-checked={reason === r.value}
            onClick={() => setReason(r.value)}
            className={cx('flex w-full items-center justify-between rounded-xl border px-3.5 py-3 text-left text-sm', reason === r.value ? 'border-fg bg-raise font-medium' : 'border-line hover:bg-raise/60')}
          >
            {r.label}
            {reason === r.value && <Check className="size-4" />}
          </button>
        ))}
      </div>
      <label className="block">
        <span className="mb-1.5 block text-sm font-medium">Anything else? (optional)</span>
        <textarea
          value={details}
          onChange={(e) => setDetails(e.target.value.slice(0, 1000))}
          rows={3}
          placeholder="e.g. I sent it to my friend's address but they see nothing"
          className="w-full rounded-xl border border-line-strong bg-panel px-3.5 py-2.5 text-sm placeholder:text-faint focus:border-fg focus:outline-none"
        />
      </label>
      <Button variant="primary" className="h-12 w-full" disabled={!reason || busy} onClick={send}>
        {busy ? <Busy>Sending…</Busy> : 'Send report'}
      </Button>
    </div>
  )
}

function DisputeStatus({ d }: { d: Dispute }) {
  const open = d.status === 'open'
  return (
    <div className={cx('rounded-2xl border px-4 py-3 text-sm', open ? 'border-line' : 'border-mint/30 bg-mint/5')}>
      <p className="flex items-center gap-2 font-medium">
        {open ? <Clock className="size-4 text-dim" /> : <CheckCircle2 className="size-4 text-mint" />}
        {open ? 'Reported. Klyro is looking into it.' : d.status === 'resolved' ? 'Your report was resolved' : 'Your report was answered'}
      </p>
      {d.answer && <p className="mt-1.5 text-dim [overflow-wrap:anywhere]">{d.answer}</p>}
    </div>
  )
}

/** Common tags, offered first; any other word works too. */
const TAGS = ['Rent', 'Food', 'Family', 'Business', 'Transport', 'Bills', 'Savings']

/** The person's own reference and tag for this payment: shown under it in activity, on every device, to no one else. */
function YourReference({ id }: { id: string }) {
  const saved = usePaymentNotes()[id]
  const [note, setNote] = useState(saved?.note ?? '')
  const [tag, setTag] = useState(saved?.tag ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setNote(saved?.note ?? '')
    setTag(saved?.tag ?? '')
  }, [saved?.note, saved?.tag])
  const changed = note.trim() !== (saved?.note ?? '') || tag.trim() !== (saved?.tag ?? '')
  const save = async () => {
    setBusy(true)
    try {
      const before = saved
      await savePaymentNote(id, note.trim(), tag.trim())
      if (note.trim() || tag.trim()) toast.success('Saved')
      else if (before) toast.undo('Reference removed', () => void savePaymentNote(id, before.note, before.tag).catch(() => toast.error('Not put back', 'Try saving it again.')))
    } catch (e) {
      toast.error('Not saved', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 rounded-2xl border border-line p-3.5 text-sm">
      <p className="text-xs font-medium text-dim">Your reference, only you see it</p>
      <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 140))} placeholder="e.g. December rent, invoice 042" aria-label="Your reference for this payment" className="h-10 w-full rounded-xl bg-raise px-3 outline-none placeholder:text-faint focus:ring-2 focus:ring-line-strong" />
      <div className="flex flex-wrap gap-1.5">
        {[...new Set([...(tag && !TAGS.includes(tag) ? [tag] : []), ...TAGS])].map((t) => (
          <button key={t} type="button" onClick={() => setTag(tag === t ? '' : t)} aria-pressed={tag === t} className={cx('rounded-full border px-2.5 py-1 text-xs', tag === t ? 'border-fg bg-fg text-ink' : 'border-line text-dim hover:text-fg')}>
            {t}
          </button>
        ))}
      </div>
      {changed && (
        <Button variant="primary" className="h-9 w-full text-sm" disabled={busy} onClick={save}>
          {busy ? <Busy>Saving…</Busy> : 'Save'}
        </Button>
      )}
    </div>
  )
}

/**
 * A payment Klyro has not seen settle. A send that timed out is unknown, not failed: say so, and let the person ask the
 * network directly. Klyro never retries one until the network has answered.
 */
function NotKnownYet({ row }: { row: Row }) {
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<string | null>(null)
  const old = Date.now() - row.at > 5 * 60_000
  const check = async () => {
    if (!row.tx) return
    setBusy(true)
    try {
      const r = await stellar.receipt(row.tx)
      setAnswer(r.status === 'confirmed' ? 'The network has it: this payment went through. Your activity catches up shortly.' : r.status === 'failed' ? 'The network says this payment failed. Nothing left your account.' : 'The network has not settled it yet. Check again in a minute.')
    } catch {
      setAnswer('The network has no record of it yet. If it never appears, nothing left your account.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 rounded-2xl border border-warn/40 bg-warn/10 p-3.5 text-sm">
      <p className="font-medium text-warn">{old ? "We don't know yet if this went through" : 'Waiting for the network'}</p>
      <p className="text-xs text-dim">{old ? "Nothing is lost. Don't send it again yet: Klyro checks the network before it retries or refunds." : 'This usually takes a few seconds.'}</p>
      {answer && <p className="text-xs">{answer}</p>}
      {row.tx && old && (
        <Button className="h-9 w-full text-sm" disabled={busy} onClick={check}>
          {busy ? <Busy>Checking…</Busy> : 'Check the network'}
        </Button>
      )}
    </div>
  )
}
