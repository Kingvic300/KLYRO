import { useState } from 'react'
import { ArrowDownToLine, ArrowLeftRight, ArrowRight, Banknote, HandCoins, Landmark, ReceiptText, Shuffle } from 'lucide-react'
import { TONE, TYPE_TONE } from '../lib/colors'
import { cx } from './ui'
import type { Tx } from '../lib/api'
import { ago, chainName, num, short, TX_TYPE, when } from '../lib/format'
import { State, TxDrawer } from './TxDrawer'

const ICON: Record<string, typeof Banknote> = { deposit: ArrowDownToLine, purchase: Banknote, cashout: Landmark, bill: ReceiptText, bridge_out: Shuffle, bridge_in: Shuffle, cctp: Shuffle, move: Shuffle, payment: HandCoins }
const trim = (a: string | null) => a?.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') ?? '—'
const naira = (v: unknown) => (v === null || v === undefined ? '' : `₦${num(String(v), 0)}`)
const words = (s: string) => s.replaceAll('_', ' ')

/** What a row is about, said the way that kind of money needs it. */
function lines(t: Tx): { title: React.ReactNode; sub: string; big: string; small: string } {
  const i = t.info ?? {}
  const usd = `${trim(t.amount)} ${t.asset ?? ''}`.trim()
  const who = t.address ? short(t.address) : ''
  if (t.type === 'purchase') return { title: `Bought ${usd}`, sub: [who, i.bank && `paid to ${i.bank}`, i.rate && `rate ₦${num(String(i.rate), 2)}`].filter(Boolean).join(', '), big: naira(i.naira), small: usd }
  if (t.type === 'cashout') return { title: String(i.account ?? 'Bank payout'), sub: [i.bank, i.last4 && `••${i.last4}`, who && `from ${who}`].filter(Boolean).join(', '), big: naira(i.naira), small: usd }
  if (t.type === 'bill') return { title: String(i.product ?? 'Bill'), sub: [i.customer, who && `from ${who}`].filter(Boolean).join(', '), big: naira(i.naira), small: usd }
  if (t.type === 'deposit') return { title: i.wallet ? `For ${short(String(i.wallet))}` : 'No wallet yet', sub: [i.from && `from ${short(String(i.from))}`, i.memo ? `memo ${i.memo}` : 'no memo'].filter(Boolean).join(', '), big: usd, small: '' }
  const crosses = t.from_chain !== t.to_chain
  return {
    title: crosses ? (
      <span className="flex flex-wrap items-center gap-x-1.5">
        {chainName(t.from_chain)} <ArrowRight className="size-3.5 text-faint" /> {chainName(t.to_chain)}
      </span>
    ) : (
      `${TX_TYPE[t.type]}${t.from_chain !== 'stellar' ? ` on ${chainName(t.from_chain)}` : ''}`
    ),
    sub: [crosses && TX_TYPE[t.type], who].filter(Boolean).join(', '),
    big: usd,
    small: '',
  }
}

/** Transactions as rows; a row opens its record. */
export function TxList({ items, changed, head }: { items: Tx[]; changed?: () => void; head?: boolean }) {
  const [open, setOpen] = useState<Tx | null>(null)
  if (!items.length) return <p className="px-4 py-10 text-center text-[13px] text-dim">Nothing matches.</p>
  return (
    <>
      <div className="@container">
      {head && (
        <div className="hidden grid-cols-[2.25rem_minmax(0,1fr)_10rem_11rem_5rem] gap-x-6 border-b border-line bg-raise/40 px-4 py-2 text-[11px] font-semibold tracking-wider text-faint uppercase @3xl:grid">
          <span className="col-span-2">Transaction</span>
          <span className="text-right">Amount</span>
          <span>Status</span>
          <span className="text-right">When</span>
        </div>
      )}
      <ul className="divide-y divide-line">
        {items.map((t) => {
          const l = lines(t)
          return (
            <li key={t.type + t.id}>
              <button onClick={() => setOpen(t)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 @3xl:gap-x-6 px-4 py-3.5 text-left hover:bg-raise/50 @3xl:grid-cols-[auto_minmax(0,1fr)_10rem_11rem_5rem]">
                <span className={cx('grid size-9 place-items-center rounded-lg border', TONE[TYPE_TONE[t.type] ?? 'orange'])} aria-hidden>
                  {(() => {
                    const Icon = ICON[t.type] ?? ArrowLeftRight
                    return <Icon className="size-4" />
                  })()}
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-semibold [overflow-wrap:anywhere]">{l.title}</span>
                  <span className="block truncate text-xs text-dim">{l.sub}</span>
                  {t.error && t.state !== 'settled' && <span className="mt-0.5 block truncate text-xs text-bad">{t.error}</span>}
                </span>
                <span className="text-right">
                  <span className="block text-[15px] font-semibold num">{l.big}</span>
                  {l.small && <span className="block text-xs text-dim num">{l.small}</span>}
                </span>
                <span className="col-start-2 @3xl:col-start-auto">
                  <State v={t.state} />
                  <span className="block text-xs text-dim">{words(t.stage)}</span>
                </span>
                <span className="text-right text-xs text-dim" title={when(t.at)}>
                  {ago(t.at)}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      </div>
      {open && <TxDrawer tx={open} changed={changed} onClose={() => setOpen(null)} />}
    </>
  )
}
