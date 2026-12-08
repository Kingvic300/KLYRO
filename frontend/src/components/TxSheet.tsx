import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Banknote, Check, ExternalLink, Flag, Repeat, Share2, X } from 'lucide-react'
import { Amount, Avatar } from './Pro'
import { Button, CopyText, Skeleton, cx } from './ui'
import { toast } from './Toast'
import { short, stellar } from '../lib/stellar'
import { txTransitionName } from '../lib/viewTransition'
import type { Row } from '../pages/app/StellarActivity'

type Receipt = Awaited<ReturnType<typeof stellar.receipt>>

/**
 * One payment in full, without leaving the app: amount, who, status steps, fee, memo and what
 * to do with it (pay again, share, report). Slides up on phones, floats in the middle on desktop.
 */
export function TxSheet({ row, ngn, onClose }: { row: Row | null; ngn: number | null; onClose: () => void }) {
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
          <motion.div key="bg" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-50 bg-ink/60 backdrop-blur-sm" />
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
            className="glass glass-thick fixed! inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto rounded-b-none rounded-t-[28px] p-5 pb-8 sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[26rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[28px]"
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
    if (!row.tx) return
    let live = true
    stellar.receipt(row.tx).then(
      (x) => live && setR(x),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [row.tx])
  const memo = r?.title && r.title !== row.title ? r.title : null
  const steps = row.status === 'failed' ? (['Sent to the network', 'Failed'] as const) : (['Signed', 'Sent to the network', row.status === 'pending' ? 'Waiting for confirmation' : 'Confirmed'] as const)
  const reached = row.status === 'pending' ? 2 : steps.length
  const share = async () => {
    const url = row.tx ? `${location.origin}/receipt/${row.tx}` : ''
    const text = `Klyro: ${row.title}${url ? ` ${url}` : ''}`
    try {
      if (navigator.share) await navigator.share({ title: 'Klyro payment', text, url: url || undefined })
      else (await navigator.clipboard.writeText(text), toast.success('Copied', 'Paste it anywhere to share.'))
    } catch {
      /* closed the share sheet */
    }
  }
  const report = async () => {
    const lines = [`Payment: ${row.title}`, `When: ${new Date(row.at).toLocaleString()}`, `Status: ${row.status}`, row.tx ? `Transaction: ${row.tx}` : '', row.party ? `Other party: ${row.party}` : ''].filter(Boolean)
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      toast.success('Payment details copied', 'Paste them into your message to Klyro support.')
    } catch {
      toast.error('Could not copy', 'Your browser blocked clipboard access.')
    }
  }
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
          {row.naira ? 'Bought with naira through Paycrest' : row.dir === 'in' ? 'From ' : 'To '}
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

      <ol className="flex items-start" aria-label="Status">
        {steps.map((s, i) => {
          const done = i < reached
          const bad = s === 'Failed'
          return (
            <li key={s} className="relative flex flex-1 flex-col items-center text-center">
              {i > 0 && <span aria-hidden className={cx('absolute top-3 right-1/2 h-0.5 w-full -translate-y-1/2', done ? (bad ? 'bg-bad' : 'bg-mint') : 'bg-line-strong')} />}
              <span className={cx('relative grid size-6 place-items-center rounded-full', bad ? 'bg-bad text-white' : done ? 'bg-mint text-white' : 'border-2 border-line-strong bg-panel')}>
                {bad ? <X className="size-3.5" strokeWidth={3} /> : done ? <Check className="size-3.5" strokeWidth={3} /> : null}
              </span>
              <span className={cx('mt-1.5 px-1 text-[11px] leading-tight', done ? 'text-fg' : 'text-dim')}>{s}</span>
            </li>
          )
        })}
      </ol>

      <dl className="divide-y divide-line rounded-2xl border border-line text-sm">
        {memo && <Line k="Note">{memo}</Line>}
        <Line k="Type">{row.dir === 'in' ? 'Money in' : row.kind === 'bill' ? 'Bill' : row.kind === 'cashout' ? 'Cash out to bank' : row.kind === 'bridge' ? 'Sent to another chain' : 'Payment'}</Line>
        {row.party && (
          <Line k={row.dir === 'in' ? 'From' : 'To'}>
            <CopyText value={row.party} display={short(row.party)} />
          </Line>
        )}
        {row.tx && <Line k="Fee">{r ? `Paid by ${r.feePaidBy}` : failed ? '—' : <Skeleton className="h-4 w-24" />}</Line>}
        {row.tx && (
          <Line k="Transaction">
            <CopyText value={row.tx} display={short(row.tx)} />
          </Line>
        )}
      </dl>

      <div className="grid grid-cols-3 gap-2">
        <Action icon={<Repeat className="size-4" />} label="Pay again" to={row.again} disabled={!row.again} />
        <Action icon={<Share2 className="size-4" />} label="Share" onClick={share} />
        <Action icon={<Flag className="size-4" />} label="Report" onClick={report} />
      </div>
      {row.tx && (
        <div className="flex gap-2">
          <Link to={`/receipt/${row.tx}`} viewTransition className="flex-1">
            <Button className="w-full">Full receipt</Button>
          </Link>
          {r?.explorer && (
            <a href={r.explorer} target="_blank" rel="noreferrer" className="flex-1">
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
