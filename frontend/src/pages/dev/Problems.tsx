/** What is going wrong for an app: payouts that keep expiring unpaid with how to fix it, and the calls Klyro refused this week. */
import { useCallback, useEffect, useState } from 'react'
import { CircleCheck, TriangleAlert } from 'lucide-react'
import { Skeleton } from '../../components/ui'
import { devApps, myAddress, type AppProblems, type DevApp } from '../../lib/stellar'
import { LoadError, Setting } from './parts'

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const code = 'font-mono text-sm'

export function Problems({ app }: { app: DevApp }) {
  const [p, setP] = useState<AppProblems | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => devApps.problems(myAddress()!, app.id).then((r) => (setP(r), setError('')), (e: Error) => setError(e.message)), [app.id])
  useEffect(() => void load(), [load])

  if (error) return <LoadError what="what is failing" why={error} onRetry={load} />
  if (!p) return <div role="status" aria-label="Loading" className="space-y-3"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>
  if (!p.unpaidPayouts && !p.failures.length)
    return (
      <p className="flex items-center gap-2.5 text-dim">
        <CircleCheck className="size-5 shrink-0 text-mint" /> Nothing failed in the last 7 days.
      </p>
    )
  return (
    <>
      {p.unpaidPayouts && (
        <Setting title="Payouts are expiring unpaid" text={`Your last ${p.unpaidPayouts.ids.length} closed because no deposit came in time. The latest was due ${time(p.unpaidPayouts.lastAt)}.`}>
          <div className="rounded-3xl bg-panel p-5 shadow-[var(--k-shadow)]">
            <p className="flex items-center gap-2 font-semibold"><TriangleAlert className="size-5 shrink-0 text-warn" /> Opening a payout does not pay it</p>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-dim [overflow-wrap:anywhere]">
              <li>Send exactly <code className={code}>deposit.amount</code> to <code className={code}>deposit.address</code>, with <code className={code}>deposit.memo</code> when there is one.</li>
              <li>Do it before <code className={code}>deposit.expiresAt</code>.</li>
              <li>To try again after it expires, use a new <code className={code}>idempotencyKey</code>. The old one answers <code className={code}>payout_expired</code>.</li>
            </ol>
            <p className="mt-4 text-sm break-all text-dim">{p.unpaidPayouts.ids.map((id) => <span key={id} className="mr-3 inline-block font-mono">{id}</span>)}</p>
          </div>
        </Setting>
      )}
      {p.failures.length > 0 && (
        <Setting title="Calls that failed" text="The last 7 days, newest first. The same mistake is counted on one line.">
          <ul className="divide-y divide-line border-y border-line">
            {p.failures.map((f) => (
              <li key={`${f.method}${f.path}${f.status}${f.code}`} className="flex gap-4 py-4">
                <span className="grid h-9 min-w-9 shrink-0 place-items-center rounded-full bg-bad/10 px-2 font-semibold text-bad tabular-nums" title={`${f.count} times`}>{f.count}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium [overflow-wrap:anywhere]">{f.reason ?? (f.status >= 500 ? 'Klyro failed. Try again with the same key.' : 'No reason was recorded.')}</p>
                  <p className="mt-1 text-sm text-dim [overflow-wrap:anywhere]">{f.method} {f.path}, answered {f.status}{f.code ? ` ${f.code}` : ''} · {time(f.lastAt)}</p>
                </div>
              </li>
            ))}
          </ul>
        </Setting>
      )}
    </>
  )
}
