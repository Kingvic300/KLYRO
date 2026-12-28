import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Landmark, ReceiptText, X } from 'lucide-react'
import { api, type Tx } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, chainName, short, TX_TYPE } from '../lib/format'
import { Fields } from './Value'
import { Actions, hasActions } from './Actions'
import { NetworkLogo, TokenLogo } from './TokenLogo'
import { ErrorBox, Sk, SkList, cx, useLoad } from './ui'

export const STATE_TONE: Record<Tx['state'], string> = { settled: 'text-mint', pending: 'text-warn', failed: 'text-bad', refunded: 'text-dim' }

/** The dot for a status: bigger and brighter than the text colour, with a soft ring, so it reads at a glance. */
export const STATE_DOT: Record<Tx['state'], string> = {
  settled: 'bg-dot-ok ring-dot-ok/25',
  pending: 'bg-dot-warn ring-dot-warn/25',
  failed: 'bg-dot-bad ring-dot-bad/25',
  refunded: 'bg-dim ring-dim/20',
}

/**
 * `stage`: the order's own status. One that ran out of time is not a failure, and says so. `paidTo`: the app whose own account
 * got the money. The app still owes it to its customer, so it is not just settled.
 */
export function State({ v, stage, paidTo }: { v: Tx['state']; stage?: string; paidTo?: string | number | null }) {
  const lapsed = stage === 'expired'
  return (
    <span className={cx('inline-flex items-center gap-2 text-sm font-medium', lapsed ? STATE_TONE.refunded : STATE_TONE[v])}>
      <span className={cx('size-2 shrink-0 rounded-full ring-[3px]', lapsed ? STATE_DOT.refunded : STATE_DOT[v])} />
      {lapsed ? 'Expired' : paidTo ? `Paid to ${paidTo}’s account` : v[0]!.toUpperCase() + v.slice(1)}
    </span>
  )
}

const trim = (a: string | null) => a?.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') ?? '—'

/** Where the money went, by logo. One name when it stayed on a chain. */
export function Route({ from, to }: { from: string | null; to: string | null }) {
  const stop = (c: string | null) => (
    <span className="inline-flex items-center gap-2 font-medium">
      {c === 'bank' ? <Landmark className="size-5 text-dim" /> : c === 'bill' ? <ReceiptText className="size-5 text-dim" /> : <NetworkLogo network={c ?? '?'} className="size-6" />}
      {chainName(c)}
    </span>
  )
  return from === to ? (
    <span>{stop(from)}</span>
  ) : (
    <span className="inline-flex flex-wrap items-center gap-2.5">
      {stop(from)}
      <ArrowRight aria-label="to" className="size-4 text-dim" />
      {stop(to)}
    </span>
  )
}

/** One transaction in full, with the records that share its transaction hashes, centred on screen (a bottom sheet on phones). */
export function TxDrawer({ tx, onClose, changed }: { tx: Pick<Tx, 'type' | 'id'>; onClose: () => void; changed?: () => void }) {
  const { network } = useAdmin()
  const ref = useRef<HTMLDialogElement>(null)
  const [at, setAt] = useState(tx)
  useEffect(() => ref.current?.showModal(), [])
  const d = useLoad(() => api.transaction(at.type, at.id), [at.type, at.id])
  const s = d.data?.summary
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label="Transaction details" className="mx-auto mt-auto mb-0 max-h-[92dvh] w-full max-w-full overflow-hidden rounded-t-[28px] bg-panel text-fg shadow-[var(--k-shadow-3)] open:flex open:flex-col sm:my-auto sm:w-[min(40rem,calc(100vw-2rem))] sm:rounded-[28px]">
      <div className="night relative shrink-0 !rounded-none !border-0 px-6 pt-6 pb-7 sm:px-8 sm:pt-7">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium text-dim">{TX_TYPE[at.type] ?? at.type}</h2>
          <button onClick={() => ref.current?.close()} aria-label="Close" className="-mr-2 grid size-10 place-items-center rounded-full bg-raise text-fg hover:bg-line-strong">
            <X className="size-4.5" />
          </button>
        </div>
        {s ? (
          <>
            <div className="mt-3 flex items-center gap-4">
              {s.asset && <TokenLogo symbol={s.asset} network={s.from_chain} className="size-14" />}
              <p className="min-w-0 text-[34px] leading-none font-semibold tracking-[-0.03em] [overflow-wrap:anywhere] num sm:text-[42px]">
                {trim(s.amount)} <span className="text-xl text-dim">{s.asset}</span>
              </p>
            </div>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm">
              <Route from={s.from_chain} to={s.to_chain} />
              <State v={s.state} stage={s.stage} paidTo={s.info?.paid_to_app} />
            </div>
          </>
        ) : (
          <Sk className="mt-4 h-24 w-full !rounded-2xl opacity-20" />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {d.error ? (
        <ErrorBox error={d.error} onRetry={d.reload} />
      ) : !d.data || !s ? (
        <SkList rows={8} avatar={false} />
      ) : (
        <>
          {s.who && (
            <div className="border-b border-line px-6 py-4 sm:px-8">
              <p className="text-sm text-dim">Who</p>
              <p className="mt-1 text-lg font-semibold [overflow-wrap:anywhere]">{s.address?.startsWith('C') && !s.info?.app_id ? <Link to={`/users/${s.address}`} onClick={onClose} className="hover:underline">{s.who}</Link> : s.who}</p>
            </div>
          )}
          {s.info?.paid_to_app && (
            <p className="border-b border-line px-6 py-4 text-[15px] sm:px-8">
              This went to {s.info.paid_to_app}’s own account, not to the customer. It is up to {s.info.paid_to_app} to pass it on.
            </p>
          )}
          {s.note && <p className="border-b border-line px-6 py-4 text-[15px] sm:px-8">{s.note}</p>}
          {s.error && <p className="border-b border-line bg-bad/5 px-6 py-4 text-sm text-bad sm:px-8 [overflow-wrap:anywhere]">{s.error}</p>}
          {!!d.data.disputes.length && (
            <p className="border-b border-line px-6 py-4 text-sm sm:px-8">
              {d.data.disputes.map((x) => (
                <Link key={x.id} to={`/r/disputes?q=${x.id}`} onClick={onClose} className="block font-semibold text-acid-ink hover:underline">
                  Disputed ({x.status}): open the case
                </Link>
              ))}
            </p>
          )}
          {!!d.data.related.length && (
            <div className="border-b border-line">
              <p className="px-6 pt-4 pb-1 text-sm text-dim sm:px-8">Related records</p>
              {d.data.related.map((r) => (
                <button key={r.type + r.id} onClick={() => setAt(r)} className="flex w-full items-center gap-3 px-6 py-2.5 text-left sm:px-8 text-sm hover:bg-raise/50">
                  <span className="flex-1">{TX_TYPE[r.type]}</span>
                  <State v={r.state} />
                  <span className="text-xs text-dim">{ago(r.at)}</span>
                </button>
              ))}
            </div>
          )}
          {at.type === 'deposit' && hasActions('deposits', d.data.record) && (
            <div className="border-b border-line p-6 sm:px-8">
              <Actions resource="deposits" row={d.data.record} done={() => (d.reload(), changed?.())} />
            </div>
          )}
          {/* The header already gives the amount and asset. */}
          <Fields row={Object.fromEntries(Object.entries(d.data.record).filter(([k, v]) => v !== null && v !== '' && !(k === 'amount' && s.amount != null) && !(k === 'asset' && s.asset) && k !== 'status'))} network={network} />
          {s.address?.startsWith('C') && (
            <div className="px-6 pb-7 sm:px-8">
              <Link to={`/users/${s.address}`} onClick={onClose} className="text-sm font-semibold text-acid-ink hover:underline">
                Open wallet {short(s.address)}
              </Link>
            </div>
          )}
        </>
      )}
      </div>
    </dialog>
  )
}
