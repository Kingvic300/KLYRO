import type { ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CheckCircle2, ExternalLink, RefreshCw } from 'lucide-react'
import { api, type Row } from '../lib/api'
import { ago, explorer, short, when } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Actions, hasActions } from '../components/Actions'
import { Button, CopyText, ErrorBox, Sk, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { TONE, type ToneName } from '../lib/colors'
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

type Entry = { q: (typeof QUEUES)[number]; row: Row | null; key: string }

/** Everything waiting, in one list on the left; the one you pick opens on the right. */
export default function Inbox() {
  const ov = useLoad(() => api.overview(), [])
  const [sp, setSp] = useSearchParams()
  const waiting = QUEUES.filter((q) => (ov.data?.attention[q.key] ?? 0) > 0)
  const only = waiting.find((q) => q.key === sp.get('q'))
  const list = useLoad<Entry[]>(
    async () =>
      (
        await Promise.all(
          (only ? [only] : waiting).map(async (q): Promise<Entry[]> => {
            if (q.link) return [{ q, row: null, key: q.key }]
            const r = await api.browse(q.resource, { filters: q.fixed, limit: 50, sort: 'asc' })
            return r.items.map((row) => ({ q, row, key: `${q.key}:${String(row.id ?? row.op_id)}` }))
          }),
        )
      ).flat(),
    [only?.key, waiting.map((q) => `${q.key}${ov.data?.attention[q.key]}`).join()],
  )
  const picked = list.data?.find((e) => e.key === sp.get('item')) ?? list.data?.[0]
  const pick = (next: Record<string, string>) => setSp({ ...(only ? { q: only.key } : {}), ...next }, { replace: true })
  const changed = () => (ov.reload(), list.reload())
  const total = waiting.reduce((n, q) => n + (ov.data?.attention[q.key] ?? 0), 0)

  return (
    <>
      <PageHead title="Inbox" sub="People waiting for an answer and money that is stuck.">
        <Button onClick={changed}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error ? (
        <ErrorBox error={ov.error} onRetry={ov.reload} />
      ) : !ov.data ? (
        <Sk className="h-96 w-full rounded-xl" />
      ) : !waiting.length ? (
        <div className="rounded-2xl border border-mint/30 bg-mint/10 px-6 py-14 text-center">
          <CheckCircle2 className="mx-auto size-9 text-mint" />
          <p className="mt-3 font-display text-lg font-semibold">Nothing is waiting</p>
          <p className="mt-1 text-sm text-dim">No money is stuck and no one is waiting for an answer.</p>
        </div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap gap-2">
            <button aria-pressed={!only} onClick={() => setSp({}, { replace: true })} className={cx('rounded-full border px-3 py-1.5 text-[13px] font-semibold', !only ? 'border-fg bg-fg text-ink' : 'border-line-strong')}>
              All {total}
            </button>
            {waiting.map((q) => (
              <button key={q.key} aria-pressed={only?.key === q.key} onClick={() => setSp({ q: q.key }, { replace: true })} className={cx('rounded-full border px-3 py-1.5 text-[13px] font-semibold', TONE[KIND[q.resource] ?? 'orange'], only?.key === q.key && 'ring-2 ring-current')}>
                {q.label} {ov.data!.attention[q.key]}
              </button>
            ))}
          </div>

          {list.error ? (
            <ErrorBox error={list.error} onRetry={list.reload} />
          ) : !list.data ? (
            <Sk className="h-96 w-full rounded-xl" />
          ) : (
            <div className="grid items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
              <ul className="card max-h-[70vh] divide-y divide-line overflow-y-auto">
                {list.data.map((e) => {
                  const on = e.key === picked?.key
                  return (
                    <li key={e.key}>
                      <button onClick={() => pick({ item: e.key })} aria-current={on} className={cx('flex w-full gap-3 px-3.5 py-3 text-left', on ? 'bg-raise' : 'hover:bg-raise/50')}>
                        <span className={cx('mt-0.5 h-9 w-1 shrink-0 rounded-full border', TONE[KIND[e.q.resource] ?? 'orange'])} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[13px] font-semibold">{e.q.label}</span>
                            {e.row && <span className="shrink-0 text-[11px] text-dim">{ago(s(e.row.created_at))}</span>}
                          </span>
                          <span className="block truncate text-xs text-dim">{e.row ? preview(e.row) : e.q.why}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              {picked && (
                <section className="min-w-0 space-y-3">
                  <p className="text-[13px] text-dim">{picked.q.why}</p>
                  {picked.row ? (
                    <ol>
                      <Case key={picked.key} resource={picked.q.resource} row={picked.row} done={changed} />
                    </ol>
                  ) : (
                    <Link to={picked.q.link!} className="text-[13px] font-semibold text-acid-ink hover:underline">
                      Open them in the list
                    </Link>
                  )}
                </section>
              )}
            </div>
          )}
        </>
      )}
    </>
  )
}

const KIND: Record<string, ToneName> = { disputes: 'pink', support: 'blue', events: 'amber', webhooks: 'violet', deposits: 'green', cashout: 'red', onramp: 'amber', merchants: 'teal', dev_requests: 'violet' }

/** The one line that tells items in the same queue apart. */
const preview = (r: Row) => s(r.subject) || s(r.details) || (r.amount ? `${amt(r.amount)} ${s(r.asset)}` : '') || (r.amount_usdc ? `${amt(r.amount_usdc)} USDC` : '') || s(r.name) || s(r.email) || s(r.url) || s(r.id)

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
    <li className="card grid list-none gap-5 p-4 sm:p-6">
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
