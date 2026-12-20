/** Errors page: server and browser failures grouped by cause, with where each happened and a way to mark it resolved. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, CheckCircle2, RefreshCw } from 'lucide-react'
import { api, type ErrorGroup } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, when } from '../lib/format'
import { can } from '../lib/roles'
import { Button, Card, ErrorBox, SkList, cx, toast, useLoad } from '../components/ui'
import { PageHead } from './Shell'

/** The same failure counted once, however often it happens. A resolved one reopens if it happens again. */
export default function ErrorLog() {
  const [status, setStatus] = useState('open')
  const d = useLoad(() => api.errorGroups(status), [status])
  return (
    <>
      <PageHead title="Errors" sub="Server and browser failures, grouped by cause.">
        <Button onClick={d.reload}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>
      <div role="tablist" aria-label="Status" className="mb-5 flex h-9 w-fit items-center rounded-lg bg-raise p-0.5">
        {['open', 'resolved', 'all'].map((v) => (
          <button key={v} role="tab" aria-selected={status === v} onClick={() => setStatus(v)} className={cx('h-full rounded-md px-3 text-[13px] font-medium', status === v ? 'bg-panel text-fg shadow-[var(--k-shadow-1)]' : 'text-dim hover:text-fg')}>
            {v[0]!.toUpperCase() + v.slice(1)}
          </button>
        ))}
      </div>
      {d.error ? (
        <ErrorBox error={d.error} onRetry={d.reload} />
      ) : !d.data ? (
        <Card>
          <SkList rows={5} avatar={false} />
        </Card>
      ) : !d.data.items.length ? (
        <Card>
          <div className="px-6 py-14 text-center">
            {status === 'open' && (
              <span className="mx-auto mb-3 grid size-11 place-items-center rounded-full bg-mint/10">
                <CheckCircle2 className="size-5 text-mint" />
              </span>
            )}
            <p className="text-[13px] text-dim">{status === 'open' ? 'No open errors.' : 'Nothing here.'}</p>
          </div>
        </Card>
      ) : (
        <div className="space-y-3">
          {d.data.items.map((g) => (
            <Group key={g.id} g={g} changed={d.reload} />
          ))}
        </div>
      )}
    </>
  )
}

function Group({ g, changed }: { g: ErrorGroup; changed: () => void }) {
  const { role } = useAdmin()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const mark = (resolved: boolean) => api.setErrorStatus(g.id, resolved, note.trim()).then(() => (toast.ok(resolved ? 'Marked resolved.' : 'Reopened.'), changed()), (e: Error) => toast.bad(e.message))
  return (
    <Card>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-4 p-4 text-left transition-colors hover:bg-raise/30 sm:px-5">
        <span className={cx('mt-0.5 grid min-w-11 place-items-center rounded-lg px-2 py-1.5 font-display text-[15px] font-semibold num', g.status === 'resolved' ? 'bg-mint/10 text-mint' : g.last_day ? 'bg-bad/10 text-bad' : 'bg-raise text-dim')} title="Times it happened">
          {g.count}
        </span>
        <span className="min-w-0">
        <p className="font-mono text-[13px] font-semibold [overflow-wrap:anywhere]">{g.message}</p>
        <p className="mt-1.5 text-xs text-dim [overflow-wrap:anywhere]">
          {g.count} {g.count === 1 ? 'time' : 'times'}, {g.last_day} in the last day. Last {ago(g.last_seen)}, first {ago(g.first_seen)}
          {g.place ? `, at ${g.place}` : ''}
        </p>
        {g.status === 'resolved' && (
          <p className="mt-1.5 text-xs text-mint">
            Resolved by {g.resolved_by}
            {g.resolution ? `: ${g.resolution}` : ''}
          </p>
        )}
        </span>
        <ChevronDown className={cx('mt-1 size-4 text-faint transition-transform', open && 'rotate-180')} />
      </button>
      {open && <Occurrences id={g.id} />}
      {open && can(role, 'review') && (
        <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3 sm:px-5">
          {g.status === 'open' ? (
            <>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What fixed it (optional)" aria-label="What fixed it" className="h-9 min-w-48 flex-1 rounded-lg bg-panel px-3 text-[13px] ring-1 ring-inset ring-line focus:ring-line-strong focus:outline-none" />
              <Button variant="primary" onClick={() => void mark(true)}>
                Mark resolved
              </Button>
            </>
          ) : (
            <Button onClick={() => void mark(false)}>Reopen</Button>
          )}
        </div>
      )}
    </Card>
  )
}

function Occurrences({ id }: { id: string }) {
  const d = useLoad(() => api.errorGroup(id), [id])
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />
  if (!d.data) return <SkList rows={3} avatar={false} />
  return (
    <div className="border-t border-line bg-raise/20 p-4 sm:px-5">
      {d.data.stack && <pre className="mb-3 max-h-64 overflow-auto rounded-lg border border-line bg-raise/40 p-3 font-mono text-xs">{d.data.stack}</pre>}
      <ul className="divide-y divide-line text-xs">
        {d.data.occurrences.map((o) => (
          <li key={o.id} className="flex flex-wrap gap-x-3 py-1.5">
            <span className="text-dim num">{when(o.at)}</span>
            <span className="min-w-0 flex-1 truncate font-mono">{o.path ? `${o.method} ${o.path}` : 'Background job'}</span>
            {o.request_id && (
              <Link to={`/system?request=${o.request_id}`} className="font-semibold text-acid-ink hover:underline">
                View request
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
