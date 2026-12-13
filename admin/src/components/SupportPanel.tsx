import { useState } from 'react'
import { api } from '../lib/api'
import { useAdmin } from '../lib/context'
import { when } from '../lib/format'
import { can } from '../lib/roles'
import { Button, ErrorBox, SkList, cx, toast, useLoad } from './ui'

/** One support conversation, with the reply box. */
export function SupportPanel({ id, done }: { id: string; done: () => void }) {
  const { role } = useAdmin()
  const d = useLoad(() => api.supportThread(id), [id])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />
  if (!d.data) return <SkList rows={3} avatar={false} />
  const { thread, messages } = d.data
  const run = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try {
      await f()
      toast.ok(ok)
      setText('')
      d.reload()
      done()
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-[13px] font-semibold [overflow-wrap:anywhere]">{thread.subject}</p>
      <ul className="max-h-80 space-y-2 overflow-y-auto">
        {messages.map((m) => (
          <li key={m.id} className={cx('max-w-[90%] rounded-lg border border-line px-3 py-2 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]', m.fromStaff ? 'ml-auto bg-raise' : 'bg-panel')}>
            {m.body}
            <span className="mt-1 block text-[11px] text-dim">
              {m.fromStaff ? m.author : 'Them'}, {when(m.at)}
            </span>
          </li>
        ))}
      </ul>
      {can(role, 'disputes') && (
        <>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} aria-label="Reply" placeholder="Your reply. They see it exactly as written." className="w-full rounded-lg border border-line-strong bg-panel px-3 py-2 text-[13px]" />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy || text.trim().length < 2} onClick={() => void run(() => api.supportReply(id, text.trim()), 'Sent.')}>
              Send reply
            </Button>
            <Button disabled={busy} onClick={() => void run(() => api.supportClose(id, thread.status !== 'closed'), thread.status === 'closed' ? 'Reopened.' : 'Closed.')}>
              {thread.status === 'closed' ? 'Reopen' : 'Close conversation'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
