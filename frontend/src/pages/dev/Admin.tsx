import { useCallback, useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { DevShell } from './DevShell'
import { Button, CopyText, Dot, Field, Panel, SkeletonPanel, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { devAdmin, type AccessRequest } from '../../lib/stellar'

const TOKEN = 'klyro.adminToken'
const TABS: { id: AccessRequest['status']; label: string }[] = [
  { id: 'pending', label: 'Waiting' },
  { id: 'approved', label: 'Approved' },
  { id: 'redeemed', label: 'Using it' },
  { id: 'rejected', label: 'Rejected' },
]

/** Staff: review developer access requests. The admin token stays in this tab only. */
export default function Admin() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN) ?? '')
  const [input, setInput] = useState('')
  const [tab, setTab] = useState<AccessRequest['status']>('pending')
  const [items, setItems] = useState<AccessRequest[] | null>(null)
  const [codes, setCodes] = useState<Record<string, { code: string; emailed: boolean }>>({})

  const load = useCallback(() => {
    if (!token) return
    setItems(null)
    devAdmin.list(token, tab).then(
      (r) => setItems(r.items),
      (e: Error & { status?: number }) => {
        toast.error('Could not load requests', e.message)
        if (e.status === 401) (sessionStorage.removeItem(TOKEN), setToken(''))
        setItems([])
      },
    )
  }, [token, tab])
  useEffect(load, [load])

  if (!token)
    return (
      <DevShell>
        <h1 className="font-display text-4xl font-semibold tracking-tight">Developer requests</h1>
        <Panel className="mt-8" label="Staff only" aside={<ShieldCheck className="size-3.5 text-dim" />}>
          <div className="space-y-3 p-6">
            <Field label="Admin token" type="password" autoComplete="off" value={input} onChange={(e) => setInput(e.target.value)} />
            <Button variant="primary" disabled={input.length < 24} onClick={() => (sessionStorage.setItem(TOKEN, input), setToken(input), setInput(''))}>
              Continue
            </Button>
            <p className="text-xs text-dim">The token is the server's ADMIN_TOKEN. It stays in this browser tab and is forgotten when you close it.</p>
          </div>
        </Panel>
      </DevShell>
    )

  const decide = async (r: AccessRequest, approve: boolean, note: string) => {
    try {
      if (approve) {
        const out = await devAdmin.approve(token, r.id, note || undefined)
        setCodes((c) => ({ ...c, [r.id]: { code: out.code, emailed: out.emailed } }))
        toast.success('Approved', out.emailed ? `Invite code emailed to ${r.email}.` : 'Email is not set up: send the code yourself.')
      } else {
        await devAdmin.reject(token, r.id, note || undefined)
        toast.success('Rejected', `${r.company} was told by email.`)
      }
      load()
    } catch (e) {
      toast.error('Not saved', (e as Error).message)
    }
  }

  return (
    <DevShell wide>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-display text-4xl font-semibold tracking-tight">Developer requests</h1>
        <Button variant="quiet" onClick={() => (sessionStorage.removeItem(TOKEN), setToken(''))}>
          Sign out
        </Button>
      </div>
      <div className="mt-6 mb-5 flex flex-wrap gap-2" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={cx('h-9 rounded-full border px-4 text-sm', tab === t.id ? 'border-fg bg-panel font-medium' : 'border-line text-dim hover:border-line-strong')}>
            {t.label}
          </button>
        ))}
      </div>
      {Object.entries(codes).length > 0 && (
        <Panel className="mb-5" label="Codes issued now">
          <ul className="divide-y divide-line">
            {Object.entries(codes).map(([id, c]) => (
              <li key={id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                <CopyText value={c.code} className="font-mono text-base font-semibold" />
                <span className="text-dim">{c.emailed ? 'Emailed to the applicant' : 'Not emailed: send it yourself'}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {!items ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <SkeletonPanel rows={3} />
          <SkeletonPanel rows={3} />
        </div>
      ) : items.length === 0 ? (
        <Panel>
          <p className="p-6 text-sm text-dim">Nothing here.</p>
        </Panel>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {items.map((r) => (
            <RequestCard key={r.id} r={r} onDecide={decide} />
          ))}
        </div>
      )}
    </DevShell>
  )
}

function RequestCard({ r, onDecide }: { r: AccessRequest; onDecide: (r: AccessRequest, approve: boolean, note: string) => Promise<void> }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const act = async (approve: boolean) => {
    setBusy(true)
    await onDecide(r, approve, note.trim())
    setBusy(false)
  }
  return (
    <Panel label={r.company} aside={<span className="flex items-center gap-1.5 text-xs text-dim"><Dot tone={r.status === 'rejected' ? 'bad' : r.status === 'pending' ? 'warn' : 'acid'} /> {r.status}</span>}>
      <div className="space-y-3 p-5 text-sm">
        <p>
          {r.name} · <a href={`mailto:${r.email}`} className="underline underline-offset-2">{r.email}</a>
          {r.website && (
            <>
              {' '}· <a href={r.website} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">{r.website.replace(/^https?:\/\//, '')}</a>
            </>
          )}
        </p>
        <p className="rounded-xl bg-raise px-3 py-2 whitespace-pre-wrap">{r.useCase}</p>
        <p className="text-xs text-dim">
          {r.volume ? `Volume: ${r.volume} · ` : ''}Asked {new Date(r.createdAt).toLocaleString()}
          {r.note ? ` · Note: ${r.note}` : ''}
        </p>
        {(r.status === 'pending' || r.status === 'approved') && (
          <>
            <Field label="Note to the applicant (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="flex gap-2">
              <Button variant="primary" disabled={busy} onClick={() => act(true)}>
                {r.status === 'approved' ? 'Send a new code' : 'Approve and email a code'}
              </Button>
              <Button variant="danger" disabled={busy} onClick={() => act(false)}>
                Reject
              </Button>
            </div>
          </>
        )}
      </div>
    </Panel>
  )
}
