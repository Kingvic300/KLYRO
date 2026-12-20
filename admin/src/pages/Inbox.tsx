import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Check, CheckCircle2, ChevronDown, ExternalLink, RefreshCw } from 'lucide-react'

import { api, type Row, type Tx } from '../lib/api'
import { ago, explorer, short, when } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Actions, hasActions } from '../components/Actions'
import { Button, CopyText, ErrorBox, Sk, SkList, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { TxList } from '../components/TxList'
import { PageHead } from './Shell'

/** Every queue that needs a person. Each one is a list of cases, with the action inside the case. */
const QUEUES: { key: string; label: string; resource: string; fixed?: Record<string, string>; link?: string; why: string }[] = [
  { key: 'disputesOpen', label: 'Disputes', resource: 'disputes', fixed: { status: 'open' }, why: 'People saying a transaction went wrong. Ones Klyro could answer itself never reach this list.' },
  { key: 'supportOpen', label: 'Support messages', resource: 'support', fixed: { status: 'open', last_from: 'user' }, why: 'People waiting for a reply.' },
  { key: 'pendingLate', label: 'Slow transactions', resource: 'events', link: '/transactions?state=pending', why: 'Still pending after 15 minutes.' },
  { key: 'webhooksDead', label: 'Failed webhooks', resource: 'webhooks', fixed: { status: 'dead' }, why: 'Klyro gave up delivering these this week.' },
  { key: 'depUnmatched', label: 'Deposits with no wallet', resource: 'deposits', fixed: { status: 'unmatched' }, why: 'Sent from an outside account without a memo Klyro knows. Ones from Klyro wallets go back automatically; these may be exchanges, which need their own memo.' },
  { key: 'depFailed', label: 'Failed sends', resource: 'deposits', fixed: { status: 'failed' }, why: 'Klyro tried to send these on and it failed. A failed send can still have gone through: check the explorer first.' },
  { key: 'cashoutRefundDue', label: 'Cash-out refunds due', resource: 'cashout', fixed: { status: 'refund_due' }, why: 'The bank payout did not complete. The USDC has to go back to the person.' },
  { key: 'merchantsPending', label: 'Merchants to review', resource: 'merchants', fixed: { status: 'pending' }, why: 'Businesses asking to show as verified.' },
  { key: 'devPending', label: 'Developer access', resource: 'dev_requests', fixed: { status: 'pending' }, why: 'Developers asking for API access.' },
  { key: 'cashoutStuck', label: 'Stuck cash-outs', resource: 'cashout', link: '/transactions/deposits?type=cashout', why: 'Open for over an hour, or carrying an error.' },
  { key: 'onrampStuck', label: 'Stuck naira purchases', resource: 'onramp', link: '/transactions/deposits?type=purchase', why: 'Open for over an hour, or carrying an error.' },
]

const REASON: Record<string, string> = {
  not_received: "says the other person didn't get it",
  wrong_amount: 'says the amount is wrong',
  wrong_recipient: 'says it went to the wrong person',
  refund_missing: 'is waiting for a refund',
  not_me: "says they didn't make this payment",
  other: 'reported a problem',
}

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v))
export const amt = (v: unknown) => s(v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')

type Queue = (typeof QUEUES)[number]
const ROW = 'relative flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13px] transition-colors'
const ON = 'bg-panel font-semibold text-fg shadow-[var(--k-shadow-1)] ring-1 ring-line'
const BADGE = 'min-w-5 rounded-md px-1.5 text-center text-[11px] leading-5 font-bold num'

/** Everything waiting, queue by queue, with the items on the page. The side list shows every queue, clear or not. */
export default function Inbox() {
  const ov = useLoad(() => api.overview(), [])
  const [sp, setSp] = useSearchParams()
  const n = (q: Queue) => ov.data?.attention[q.key] ?? 0
  const waiting = QUEUES.filter((q) => n(q) > 0)
  const only = waiting.find((q) => q.key === sp.get('q'))
  const total = waiting.reduce((sum, q) => sum + n(q), 0)
  const [round, setRound] = useState(0)
  const changed = () => (ov.reload(), setRound((r) => r + 1))

  return (
    <>
      <PageHead title="Inbox" sub={!ov.data ? 'People waiting for an answer and money that is stuck.' : total ? `${total} ${total === 1 ? 'thing is' : 'things are'} waiting on you.` : 'Nothing is waiting on you.'}>
        <Button onClick={changed}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error ? (
        <ErrorBox error={ov.error} onRetry={ov.reload} />
      ) : !ov.data ? (
        <Sk className="h-96 w-full rounded-[20px]" />
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[16rem_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            {!waiting.length && (
              <div className="card px-6 py-16 text-center">
                <span className="mx-auto grid size-12 place-items-center rounded-full bg-mint/10">
                  <CheckCircle2 className="size-6 text-mint" />
                </span>
                <p className="mt-3 font-display text-lg font-semibold">All clear</p>
                <p className="mt-1 text-sm text-dim">No money is stuck and no one is waiting for an answer.</p>
              </div>
            )}
            {(only ? [only] : waiting).map((q) => (
              <Section key={`${q.key}:${round}`} q={q} count={n(q)} changed={changed} />
            ))}
          </div>

          <aside className="card p-2 xl:sticky xl:top-20 xl:order-first" aria-label="Queues">
            <p className="px-3 pt-2 pb-1.5 text-[11px] font-semibold tracking-wider text-faint uppercase">Queues</p>
            <button onClick={() => setSp({}, { replace: true })} aria-pressed={!only} className={cx(ROW, !only ? ON : 'font-medium text-dim hover:bg-raise/70 hover:text-fg')}>
              {!only && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-acid" />}
              <span className="flex-1 truncate">Everything</span>
              <span className={cx(BADGE, total ? 'bg-acid text-on-acid' : 'bg-raise text-dim')}>{total}</span>
            </button>
            <div className="mx-3 my-1.5 h-px bg-line" />
            <ul className="flex flex-col gap-px">
              {[...QUEUES].sort((x, y) => Number(n(y) > 0) - Number(n(x) > 0)).map((q) => (
                <li key={q.key}>
                  <button disabled={!n(q)} aria-pressed={only?.key === q.key} onClick={() => setSp({ q: q.key }, { replace: true })} className={cx(ROW, only?.key === q.key ? ON : n(q) ? 'font-medium text-fg hover:bg-raise/70' : 'text-faint')}>
                    {only?.key === q.key && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-acid" />}
                    <span className="flex-1 truncate">{q.label}</span>
                    {n(q) ? <span className={cx(BADGE, 'bg-warn/12 text-warn')}>{n(q)}</span> : <Check className="size-3.5 shrink-0 text-mint/70" />}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}
    </>
  )
}

/** The one line that tells items in the same queue apart. */
const preview = (r: Row) => s(r.subject) || s(r.details) || (r.amount ? `${amt(r.amount)} ${s(r.asset)}` : '') || (r.amount_usdc ? `${amt(r.amount_usdc)} USDC` : '') || s(r.name) || s(r.email) || s(r.url) || s(r.id)

/** One queue: its items as rows. The first opens by itself; each opens to the case and its actions. */
function Section({ q, count, changed }: { q: Queue; count: number; changed: () => void }) {
  const list = useLoad(
    async (): Promise<{ rows: Row[]; txs: Tx[] }> => {
      if (q.key === 'pendingLate') return { rows: [], txs: (await api.transactions({ state: 'pending', sort: 'asc', limit: 20 })).items }
      return { rows: (await api.browse(q.resource, { filters: q.fixed, limit: 50, sort: 'asc' })).items, txs: [] }
    },
    [q.key],
  )
  const [open, setOpen] = useState<string | null>(null)
  const id = (r: Row) => String(r.id ?? r.op_id)
  const shown = open ?? (list.data?.rows[0] ? id(list.data.rows[0]) : '')

  return (
    <section className="card overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-display text-[15px] font-semibold">
            {q.label} <span className={cx(BADGE, 'bg-warn/12 text-warn')}>{count}</span>
          </h2>
          <p className="mt-1 max-w-2xl text-[13px] text-dim">{q.why}</p>
        </div>
        {q.link && (
          <Link to={q.link} className="text-sm font-semibold text-acid-ink hover:underline">
            Open in the list
          </Link>
        )}
      </header>
      {list.error ? (
        <ErrorBox error={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <SkList rows={2} />
      ) : q.key === 'pendingLate' ? (
        <TxList items={list.data.txs} changed={changed} />
      ) : (
        <ol className="divide-y divide-line">
          {list.data.rows.map((r) => {
            const on = shown === id(r)
            return (
              <li key={id(r)}>
                <button onClick={() => setOpen(on ? '' : id(r))} aria-expanded={on} className={cx('flex w-full items-center gap-4 px-5 py-3 text-left text-[14px] transition-colors', on ? 'bg-raise/50' : 'hover:bg-raise/40')}>
                  <span className="min-w-0 flex-1 truncate font-semibold">{preview(r)}</span>
                  <span className="shrink-0 text-xs text-dim">{ago(s(r.created_at))}</span>
                  <ChevronDown className={cx('size-4 shrink-0 text-dim transition-transform', on && 'rotate-180')} />
                </button>
                {on && (
                  <ol className="border-t border-line bg-raise/30 p-3 sm:p-4">
                    <Case resource={q.resource} row={r} done={() => (list.reload(), changed())} />
                  </ol>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

/** One case: what happened, in a sentence, with the money large and the action beside it. */
export function Case({ resource, row, done }: { resource: string; row: Row; done: () => void }) {
  const { network } = useAdmin()
  const who = resource === 'deposits' ? s(row.from_address) : s(row.address)
  const at = s(row.created_at)
  const tx = s(row.tx_hash)

  let headline: ReactNode
  let money: string | null = null
  let quote: string | null = null
  if (resource === 'disputes') {
    headline = REASON[s(row.reason)] ?? 'reported a problem'
    quote = s(row.details) || null
  } else if (resource === 'deposits') {
    money = `${amt(row.amount)} ${s(row.asset)}`
    const why = s(row.error)
    headline = `sent this to the deposit account ${why === 'no memo' ? 'without a memo' : why === 'unknown memo' ? `with memo ${s(row.memo)}, which matches no wallet` : `(${why})`}`
  } else if (resource === 'cashout') {
    money = row.amount_usdc ? `${amt(row.amount_usdc)} USDC` : null
    headline = 'is owed a refund for a cash-out that did not complete'
  } else {
    headline = s(row.name) || s(row.email) || s(row.id)
  }

  return (
    <li className="grid list-none gap-5 rounded-xl bg-panel p-4 ring-1 ring-line sm:p-5">
      <div className="min-w-0">
        <p className="text-[15px] leading-snug">
          {who && (
            <>
              <WhoLink address={who} />{' '}
            </>
          )}
          {headline}
        </p>
        {money && <p className="mt-2 font-display text-[26px] leading-none font-semibold tracking-tight num">{money}</p>}
        {quote && <blockquote className="mt-3 border-l-2 border-line-strong pl-3 text-[14px] text-dim italic [overflow-wrap:anywhere]">{quote}</blockquote>}
        <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-[12px] text-dim">
          <div>
            <dt className="sr-only">When</dt>
            <dd title={when(at)}>{ago(at)}</dd>
          </div>
          {tx && (
            <div className="flex items-center gap-1.5">
              <dt>Transaction</dt>
              <dd className="flex items-center gap-1">
                <CopyText value={tx} display={short(tx)} className="font-mono text-fg" />
                <a href={explorer(network, 'tx', tx)} target="_blank" rel="noreferrer" aria-label="Open on Stellar Expert" className="hover:text-fg">
                  <ExternalLink className="size-3" />
                </a>
              </dd>
            </div>
          )}
          {resource !== 'disputes' && resource !== 'deposits' && !!row.status && (
            <div className="flex items-center gap-1.5">
              <dt>Status</dt>
              <dd>
                <Value k="status" v={row.status} />
              </dd>
            </div>
          )}
        </dl>
      </div>
      {hasActions(resource, row) && (
        <div className="border-t border-line pt-4">
          <Actions resource={resource} row={row} done={done} />
        </div>
      )}
    </li>
  )
}

/** A wallet as a short link: Klyro wallets open their page here, outside accounts open on the explorer. */
function WhoLink({ address }: { address: string }) {
  const { network } = useAdmin()
  const cls = 'font-mono text-[13px] font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg'
  return address.startsWith('C') ? (
    <Link to={`/users/${address}`} className={cls}>
      {short(address)}
    </Link>
  ) : (
    <a href={explorer(network, 'account', address)} target="_blank" rel="noreferrer" className={cls} title="Outside account: opens on Stellar Expert">
      {short(address)}
    </a>
  )
}
