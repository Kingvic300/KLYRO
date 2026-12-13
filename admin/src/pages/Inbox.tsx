import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, CheckCircle2, RefreshCw } from 'lucide-react'
import { api } from '../lib/api'
import { useAdmin, useResource } from '../lib/context'
import { DataTable } from '../components/DataTable'
import { Button, Card, ErrorBox, SkCard, SkTable, cx, useLoad } from '../components/ui'
import { PageHead } from './Shell'

/** Every queue that needs a person. Each one opens in place, with the action beside the record. */
const QUEUES: { key: string; label: string; why: string; resource: string; fixed?: Record<string, string>; link?: string }[] = [
  { key: 'disputesOpen', label: 'Disputes', why: 'People saying a transaction went wrong. Ones Klyro could answer itself (already sent back or refunded) never reach this list.', resource: 'disputes', fixed: { status: 'open' } },
  { key: 'depUnmatched', label: 'Deposits with no wallet', why: 'Money reached the shared deposit account without a memo Klyro knows, from a G account (often an exchange, which needs its own memo). Ones from Klyro wallets are sent back automatically.', resource: 'deposits', fixed: { status: 'unmatched' } },
  { key: 'depFailed', label: 'Failed forwards', why: 'Klyro tried to forward these and it failed. Check the wallet on the explorer first: a failed forward can still have gone through.', resource: 'deposits', fixed: { status: 'failed' } },
  { key: 'cashoutRefundDue', label: 'Cash-out refunds due', why: 'The bank payout did not complete. The USDC has to go back to the person.', resource: 'cashout', fixed: { status: 'refund_due' } },
  { key: 'merchantsPending', label: 'Merchants to review', why: 'Businesses asking to show as verified.', resource: 'merchants', fixed: { status: 'pending' } },
  { key: 'devPending', label: 'Developer access requests', why: 'Developers asking for API access.', resource: 'dev_requests', fixed: { status: 'pending' } },
  { key: 'cashoutStuck', label: 'Cash-outs stuck or with an error', why: 'Open for over an hour, or carrying an error.', resource: 'cashout', link: '/r/cashout' },
  { key: 'onrampStuck', label: 'Naira purchases stuck or with an error', why: 'Open for over an hour, or carrying an error.', resource: 'onramp', link: '/r/onramp' },
]

export default function Inbox() {
  const ov = useLoad(() => api.overview(), [])
  const [sp, setSp] = useSearchParams()
  const waiting = QUEUES.filter((q) => (ov.data?.attention[q.key] ?? 0) > 0)
  const current = waiting.find((q) => q.key === sp.get('q')) ?? waiting[0]
  const total = waiting.reduce((a, q) => a + (ov.data?.attention[q.key] ?? 0), 0)

  return (
    <>
      <PageHead title="Inbox" sub="Everything that is waiting for a person. Open a record to act on it.">
        <Button variant="ghost" onClick={ov.reload}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error ? (
        <ErrorBox error={ov.error} onRetry={ov.reload} />
      ) : !ov.data ? (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <SkCard />
          <SkCard>
            <SkTable cols={5} rows={5} />
          </SkCard>
        </div>
      ) : !waiting.length ? (
        <div className="card flex flex-col items-center gap-3 px-6 py-16 text-center">
          <CheckCircle2 className="size-8 text-mint" />
          <p className="font-display text-lg font-semibold">Nothing is waiting</p>
          <p className="max-w-sm text-sm text-dim">No deposits to forward, refunds to send or requests to review. This page checks again when you open it.</p>
        </div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <nav aria-label="Queues" className="card overflow-hidden">
            <p className="border-b border-line px-4 py-3 text-[13px] font-semibold">
              <span className="num">{total}</span> waiting
            </p>
            <ul className="p-1.5">
              {waiting.map((q) => {
                const on = q.key === current?.key
                return (
                  <li key={q.key}>
                    <button
                      onClick={() => setSp({ q: q.key }, { replace: true })}
                      aria-current={on}
                      className={cx('flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-[13px]', on ? 'bg-raise font-semibold text-fg' : 'text-dim hover:bg-raise/60 hover:text-fg')}
                    >
                      <span className="min-w-0 flex-1">{q.label}</span>
                      <span className={cx('min-w-6 rounded-full px-1.5 text-center text-[12px] leading-5 font-bold num', on ? 'bg-acid text-on-acid' : 'bg-raise text-fg')}>{ov.data!.attention[q.key]}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </nav>
          {current && <Queue key={current.key} q={current} count={ov.data.attention[current.key]} />}
        </div>
      )}
    </>
  )
}

function Queue({ q, count }: { q: (typeof QUEUES)[number]; count: number }) {
  const info = useResource(q.resource)
  const { network } = useAdmin()
  return (
    <Card
      title={
        <span>
          {q.label} <span className="font-normal text-dim num">· {count}</span>
        </span>
      }
      aside={
        <Link to={q.link ?? `/r/${q.resource}?${Object.entries(q.fixed ?? {}).map(([k, v]) => `f.${k}=${v}`).join('&')}`} className="inline-flex items-center gap-1 text-[12px] text-dim hover:text-fg">
          Open full table <ArrowUpRight className="size-3.5" />
        </Link>
      }
    >
      <p className="border-b border-line bg-ink/40 px-4 py-2.5 text-[13px] text-dim">{q.why}</p>
      {q.link || !info ? (
        <div className="p-4">
          <Link to={q.link ?? '/'} className="text-[13px] font-semibold text-acid-ink hover:underline">
            See them in {info?.label ?? 'the table'}
          </Link>
        </div>
      ) : (
        <DataTable info={info} network={network} urlState={false} fixed={q.fixed} toolbar={false} columns={6} />
      )}
    </Card>
  )
}
