import { useState } from 'react'
import { Link } from 'react-router-dom'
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
        <Button onClick={d.reload}>Refresh</Button>
      </PageHead>
      <div className="mb-4 flex gap-1">
        {['open', 'resolved', 'all'].map((v) => (
          <button key={v} aria-pressed={status === v} onClick={() => setStatus(v)} className={cx('rounded-md px-3 py-1 text-[13px]', status === v ? 'bg-raise font-semibold' : 'text-dim hover:text-fg')}>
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
          <p className="px-4 py-8 text-center text-[13px] text-dim">{status === 'open' ? 'No open errors.' : 'Nothing here.'}</p>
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
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="block w-full p-4 text-left">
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
      </button>
      {open && <Occurrences id={g.id} />}
      {open && can(role, 'review') && (
        <div className="flex flex-wrap gap-2 border-t border-line p-3">
          {g.status === 'open' ? (
            <>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What fixed it (optional)" aria-label="What fixed it" className="h-9 min-w-48 flex-1 rounded-lg border border-line-strong bg-panel px-3 text-[13px]" />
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
    <div className="border-t border-line p-4">
      {d.data.stack && <pre className="mb-3 max-h-64 overflow-auto rounded-lg border border-line bg-raise/40 p-3 font-mono text-xs">{d.data.stack}</pre>}
      <ul className="space-y-1 text-xs">
        {d.data.occurrences.map((o) => (
          <li key={o.id} className="flex flex-wrap gap-x-3">
            <span className="text-dim">{when(o.at)}</span>
            <span className="min-w-0 flex-1 truncate">{o.path ? `${o.method} ${o.path}` : 'Background job'}</span>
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
