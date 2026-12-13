import { useState } from 'react'
import { api } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, when } from '../lib/format'
import { can } from '../lib/roles'
import { Button, ErrorBox, Select, SkList, toast, useLoad } from './ui'

/** A dispute as a case: who has it, how urgent, what staff noted, and what happened in the wallet. */
export function CasePanel({ id }: { id: string }) {
  const { role, email } = useAdmin()
  const d = useLoad(() => api.caseOf(id), [id])
  const [note, setNote] = useState('')
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />
  if (!d.data) return <SkList rows={3} avatar={false} />
  const { dispute, notes, history, others, staff } = d.data
  const edit = can(role, 'disputes')
  const run = (f: Promise<unknown>, ok: string) => f.then(() => (toast.ok(ok), d.reload()), (e: Error) => toast.bad(e.message))
  const timeline = [
    { at: dispute.created_at, text: 'Dispute opened' },
    ...notes.map((n) => ({ at: n.created_at, text: `${n.author}: ${n.note}` })),
    ...(dispute.answered_at ? [{ at: dispute.answered_at, text: `Answered by ${dispute.answered_by}: ${dispute.answer}` }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at))
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label="Assigned to" value={dispute.assignee ?? ''} onChange={(v) => edit && run(api.triage(id, { assignee: v || null }), 'Assigned.')} options={[{ value: '', label: 'Nobody' }, ...[...new Set([...staff, email])].map((s) => ({ value: s, label: s }))]} />
        <Select label="Priority" value={dispute.priority} onChange={(v) => edit && run(api.triage(id, { priority: v }), 'Priority set.')} options={['low', 'normal', 'high', 'urgent'].map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) }))} />
      </div>
      <div>
        <p className="micro mb-1.5">Timeline</p>
        <ul className="space-y-1.5 text-[13px]">
          {timeline.map((t, i) => (
            <li key={i} className="[overflow-wrap:anywhere]">
              {t.text} <span className="text-xs text-dim">{when(t.at)}</span>
            </li>
          ))}
        </ul>
      </div>
      {can(role, 'notes') && (
        <div className="flex flex-wrap gap-2">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Staff-only note. The person never sees it." aria-label="Staff-only note" className="h-9 min-w-48 flex-1 rounded-lg border border-line-strong bg-panel px-3 text-[13px]" />
          <Button disabled={note.trim().length < 2} onClick={() => run(api.caseNote(id, note.trim()).then(() => setNote('')), 'Note saved.')}>
            Save note
          </Button>
        </div>
      )}
      <details className="text-[13px]">
        <summary className="cursor-pointer text-dim">
          Wallet history ({history.length}) and other disputes ({others.length})
        </summary>
        <ul className="mt-2 space-y-1">
          {others.map((o) => (
            <li key={o.id}>
              Dispute, {o.status}: {o.reason.replaceAll('_', ' ')} <span className="text-xs text-dim">{ago(o.created_at)}</span>
            </li>
          ))}
          {history.map((h, i) => (
            <li key={i}>
              {h.title} <span className="text-xs text-dim">{ago(h.at)}</span>
              {h.status === 'failed' && <span className="ml-1 text-xs text-bad">failed</span>}
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}
