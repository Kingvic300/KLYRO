import type { ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, CheckCircle2, ExternalLink, RefreshCw } from 'lucide-react'
import { api, type Row } from '../lib/api'
import { ago, explorer, short, when } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Actions, hasActions } from '../components/Actions'
import { Button, CopyText, ErrorBox, Sk, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'

/** Every queue that needs a person. Each one is a list of cases, with the action inside the case. */
const QUEUES: { key: string; label: string; resource: string; fixed?: Record<string, string>; link?: string; why: string }[] = [
  { key: 'disputesOpen', label: 'Disputes', resource: 'disputes', fixed: { status: 'open' }, why: 'People saying a transaction went wrong. Ones Klyro could answer itself never reach this list.' },
  { key: 'pendingLate', label: 'Slow transactions', resource: 'events', link: '/r/events?f.status=pending', why: 'Still pending after 15 minutes.' },
  { key: 'webhooksDead', label: 'Failed webhooks', resource: 'webhooks', fixed: { status: 'dead' }, why: 'Klyro gave up delivering these this week.' },
  { key: 'depUnmatched', label: 'Deposits with no wallet', resource: 'deposits', fixed: { status: 'unmatched' }, why: 'Sent from an outside account without a memo Klyro knows. Ones from Klyro wallets go back automatically; these may be exchanges, which need their own memo.' },
  { key: 'depFailed', label: 'Failed sends', resource: 'deposits', fixed: { status: 'failed' }, why: 'Klyro tried to send these on and it failed. A failed send can still have gone through: check the explorer first.' },
  { key: 'cashoutRefundDue', label: 'Cash-out refunds due', resource: 'cashout', fixed: { status: 'refund_due' }, why: 'The bank payout did not complete. The USDC has to go back to the person.' },
  { key: 'merchantsPending', label: 'Merchants to review', resource: 'merchants', fixed: { status: 'pending' }, why: 'Businesses asking to show as verified.' },
  { key: 'devPending', label: 'Developer access', resource: 'dev_requests', fixed: { status: 'pending' }, why: 'Developers asking for API access.' },
  { key: 'cashoutStuck', label: 'Stuck cash-outs', resource: 'cashout', link: '/r/cashout', why: 'Open for over an hour, or carrying an error.' },
  { key: 'onrampStuck', label: 'Stuck naira purchases', resource: 'onramp', link: '/r/onramp', why: 'Open for over an hour, or carrying an error.' },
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

export default function Inbox() {
  const ov = useLoad(() => api.overview(), [])
  const [sp, setSp] = useSearchParams()
  const waiting = QUEUES.filter((q) => (ov.data?.attention[q.key] ?? 0) > 0)
  const current = waiting.find((q) => q.key === sp.get('q')) ?? waiting[0]

  return (
    <>
      <PageHead title="Inbox" sub="Money that is stuck and people waiting for an answer.">
        <Button onClick={ov.reload}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error ? (
        <ErrorBox error={ov.error} onRetry={ov.reload} />
      ) : !ov.data ? (
        <div className="space-y-3">
          <Sk className="h-9 w-96 max-w-full rounded-lg" />
          <Sk className="h-40 w-full rounded-xl" />
          <Sk className="h-40 w-full rounded-xl" />
        </div>
      ) : !waiting.length ? (
        <div className="flex flex-col items-start gap-2 border-l-2 border-mint py-2 pl-5">
          <p className="flex items-center gap-2 font-display text-lg font-semibold">
            <CheckCircle2 className="size-5 text-mint" /> Nothing is waiting
          </p>
          <p className="max-w-md text-sm text-dim">No money is stuck and no one is waiting for an answer.</p>
        </div>
      ) : (
        <>
          <div role="tablist" aria-label="Queues" className="mb-5 flex gap-1 overflow-x-auto border-b border-line">
            {waiting.map((q) => {
              const on = q.key === current?.key
              return (
                <button
                  key={q.key}
                  role="tab"
                  aria-selected={on}
                  onClick={() => setSp({ q: q.key }, { replace: true })}
                  className={cx('-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 pb-2.5 text-[13px] whitespace-nowrap', on ? 'border-acid font-semibold text-fg' : 'border-transparent text-dim hover:text-fg')}
                >
                  {q.label}
                  <span className={cx('min-w-5 rounded-full px-1.5 text-center text-[11px] leading-[18px] font-bold num', on ? 'bg-acid text-on-acid' : 'bg-raise text-fg')}>{ov.data!.attention[q.key]}</span>
                </button>
              )
            })}
          </div>
          {current && <Queue key={current.key} q={current} onChange={ov.reload} />}
        </>
      )}
    </>
  )
}

function Queue({ q, onChange }: { q: (typeof QUEUES)[number]; onChange: () => void }) {
  const list = useLoad(() => (q.link ? Promise.resolve(null) : api.browse(q.resource, { filters: q.fixed, limit: 50, sort: 'asc' })), [q.key])
  const full = q.link ?? `/r/${q.resource}?${Object.entries(q.fixed ?? {}).map(([k, v]) => `f.${k}=${v}`).join('&')}`
  return (
    <section>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <p className="max-w-2xl text-[13px] text-dim">{q.why} Oldest first.</p>
        <Link to={full} className="inline-flex items-center gap-1 text-[12px] text-dim hover:text-fg">
          Open as a table <ArrowUpRight className="size-3.5" />
        </Link>
      </div>
      {q.link ? (
        <Link to={q.link} className="text-[13px] font-semibold text-acid-ink hover:underline">
          See them in the table
        </Link>
      ) : list.error ? (
        <ErrorBox error={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Sk className="h-40 w-full rounded-xl" />
      ) : !list.data.items.length ? (
        <p className="text-sm text-dim">All done here.</p>
      ) : (
        <ol className="space-y-3">
          {list.data.items.map((r, i) => (
            <Case key={String(r.id ?? r.op_id ?? i)} resource={q.resource} row={r} done={() => (list.reload(), onChange())} />
          ))}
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
    <li className="card grid gap-5 p-4 sm:p-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0">
        <p className="text-[15px] leading-snug">
          {who && (
            <>
              <WhoLink address={who} />{' '}
            </>
          )}
          {headline}
        </p>
        {money && <p className="mt-2 font-display text-[28px] leading-none font-semibold tracking-tight num">{money}</p>}
        {quote && <blockquote className="mt-3 border-l-2 border-line-strong pl-3 text-[14px] [overflow-wrap:anywhere]">{quote}</blockquote>}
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
        <div className="border-t border-line pt-4 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-5">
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
