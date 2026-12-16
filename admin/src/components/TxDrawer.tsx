import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { X } from 'lucide-react'
import { api, type Tx } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, chainName, short, TX_TYPE } from '../lib/format'
import { Fields } from './Value'
import { Actions, hasActions } from './Actions'
import { ErrorBox, SkList, cx, useLoad } from './ui'

export const STATE_TONE: Record<Tx['state'], string> = { settled: 'text-mint', pending: 'text-warn', failed: 'text-bad', refunded: 'text-dim' }

/** The dot for a status: bigger and brighter than the text colour, with a soft ring, so it reads at a glance. */
export const STATE_DOT: Record<Tx['state'], string> = {
  settled: 'bg-dot-ok ring-dot-ok/25',
  pending: 'bg-dot-warn ring-dot-warn/25',
  failed: 'bg-dot-bad ring-dot-bad/25',
  refunded: 'bg-dim ring-dim/20',
}

export function State({ v }: { v: Tx['state'] }) {
  return (
    <span className={cx('inline-flex items-center gap-2 text-xs font-medium', STATE_TONE[v])}>
      <span className={cx('size-2.5 shrink-0 rounded-full ring-[3px]', STATE_DOT[v])} />
      {v[0]!.toUpperCase() + v.slice(1)}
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
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label="Transaction details" className="mx-auto mt-auto mb-0 max-h-[90dvh] w-full max-w-full overscroll-contain rounded-t-3xl border border-line bg-panel text-fg shadow-[var(--k-shadow-3)] backdrop:bg-black/50 sm:my-auto sm:w-[min(36rem,calc(100vw-2rem))] sm:rounded-3xl">
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-panel px-5 py-3">
        <h2 className="font-display text-base font-semibold">{TX_TYPE[at.type] ?? at.type}</h2>
        <button onClick={() => ref.current?.close()} aria-label="Close" className="grid size-8 place-items-center rounded-md text-dim hover:bg-raise">
          <X className="size-4" />
        </button>
      </div>
      {d.error ? (
        <ErrorBox error={d.error} onRetry={d.reload} />
      ) : !d.data || !s ? (
        <SkList rows={8} avatar={false} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
            <div>
              <p className="font-display text-2xl font-semibold num">
                {s.amount ?? '—'} <span className="text-sm text-dim">{s.asset}</span>
              </p>
              <p className="text-xs text-dim">
                {chainName(s.from_chain)} to {chainName(s.to_chain)}
              </p>
            </div>
            <State v={s.state} />
          </div>
          {s.error && <p className="border-b border-line bg-bad/5 px-5 py-3 text-[13px] text-bad [overflow-wrap:anywhere]">{s.error}</p>}
          {!!d.data.disputes.length && (
            <p className="border-b border-line px-5 py-3 text-[13px]">
              {d.data.disputes.map((x) => (
                <Link key={x.id} to={`/r/disputes?q=${x.id}`} onClick={onClose} className="block font-semibold text-acid-ink hover:underline">
                  Disputed ({x.status}): open the case
                </Link>
              ))}
            </p>
          )}
          {!!d.data.related.length && (
            <div className="border-b border-line">
              <p className="px-5 pt-3 pb-1 text-xs text-dim">Related records</p>
              {d.data.related.map((r) => (
                <button key={r.type + r.id} onClick={() => setAt(r)} className="flex w-full items-center gap-3 px-5 py-2 text-left text-[13px] hover:bg-raise/50">
                  <span className="flex-1">{TX_TYPE[r.type]}</span>
                  <State v={r.state} />
                  <span className="text-xs text-dim">{ago(r.at)}</span>
                </button>
              ))}
            </div>
          )}
          {at.type === 'deposit' && hasActions('deposits', d.data.record) && (
            <div className="border-b border-line p-5">
              <Actions resource="deposits" row={d.data.record} done={() => (d.reload(), changed?.())} />
            </div>
          )}
          {/* The header already gives the amount and asset. */}
          <Fields row={Object.fromEntries(Object.entries(d.data.record).filter(([k, v]) => v !== null && v !== '' && !(k === 'amount' && s.amount != null) && !(k === 'asset' && s.asset)))} network={network} />
          {s.address?.startsWith('C') && (
            <div className="p-5">
              <Link to={`/users/${s.address}`} onClick={onClose} className="text-[13px] font-semibold text-acid-ink hover:underline">
                Open wallet {short(s.address)}
              </Link>
            </div>
          )}
        </>
      )}
    </dialog>
  )
}
