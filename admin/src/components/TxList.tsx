import { useState } from 'react'
import type { Tx } from '../lib/api'
import { ago, chainName, short, TX_TYPE, when } from '../lib/format'
import { State, TxDrawer } from './TxDrawer'

/** Transactions as rows; a row opens its record. `route` shows both ends, for cross-chain work. */
export function TxList({ items, route, wallet = true }: { items: Tx[]; route?: boolean; wallet?: boolean }) {
  const [open, setOpen] = useState<Tx | null>(null)
  if (!items.length) return <p className="px-4 py-8 text-center text-[13px] text-dim">No transactions match.</p>
  return (
    <>
      <ul className="divide-y divide-line">
        {items.map((t) => (
          <li key={t.type + t.id}>
            <button onClick={() => setOpen(t)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2.5 text-left text-[13px] hover:bg-raise/50 md:grid-cols-[minmax(0,1fr)_minmax(0,9rem)_minmax(0,9rem)_6rem_4.5rem]">
              <span className="min-w-0 truncate font-medium">
                {TX_TYPE[t.type]}
                {route && (
                  <span className="ml-2 font-normal text-dim">
                    {chainName(t.from_chain)} to {chainName(t.to_chain)}
                  </span>
                )}
              </span>
              <span className="text-right font-semibold num md:order-none">
                {t.amount?.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') ?? '—'} <span className="text-xs font-normal text-dim">{t.asset}</span>
              </span>
              <span className="hidden truncate font-mono text-xs text-dim md:block">{wallet ? short(t.address ?? '') : short(t.tx_hash ?? '')}</span>
              <State v={t.state} />
              <span className="text-right text-xs text-dim" title={when(t.at)}>
                {ago(t.at)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {open && <TxDrawer tx={open} onClose={() => setOpen(null)} />}
    </>
  )
}
