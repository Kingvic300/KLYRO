import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Developer } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, num, short, when } from '../lib/format'
import { can } from '../lib/roles'
import { confirm } from '../components/Confirm'
import { Button, Card, ErrorBox, SkList, toast, useLoad } from '../components/ui'
import { PageHead } from './Shell'

/** Every developer, with their account, apps, usage and top-ups in one place. */
export default function Developers() {
  const d = useLoad(() => api.developers(), [])
  const [q, setQ] = useState('')
  const n = q.trim().toLowerCase()
  const items = d.data?.items.filter((x) => !n || JSON.stringify([x.owner, x.company, x.email, x.contact, x.apps.map((a) => [a.name, a.id, a.key_prefix])]).toLowerCase().includes(n))
  return (
    <>
      <PageHead title="Developers" sub="Who builds on Klyro, their apps and what they use." />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Company, email, app or wallet" aria-label="Search developers" className="mb-4 h-10 w-full max-w-md rounded-lg border border-line-strong bg-panel px-3 text-[13px]" />
      {d.error ? (
        <ErrorBox error={d.error} onRetry={d.reload} />
      ) : !items ? (
        <Card>
          <SkList rows={4} avatar={false} />
        </Card>
      ) : !items.length ? (
        <Card>
          <p className="px-4 py-8 text-center text-[13px] text-dim">No developers match.</p>
        </Card>
      ) : (
        <div className="space-y-4">
          {items.map((x) => (
            <One key={x.owner} x={x} changed={d.reload} />
          ))}
        </div>
      )}
    </>
  )
}

function One({ x, changed }: { x: Developer; changed: () => void }) {
  const { role } = useAdmin()
  const revoke = async (id: string, name: string) => {
    if (!(await confirm({ title: `Revoke ${name}?`, body: 'Its API key stops working at once.', action: 'Revoke key', danger: true }))) return
    await api.revokeApp(id).then(() => (toast.ok('App revoked.'), changed()), (e: Error) => toast.bad(e.message))
  }
  const facts: [string, string | null][] = [
    ['Contact', [x.contact, x.email].filter(Boolean).join(', ') || null],
    ['Website', x.website],
    ['Building', x.use_case],
    ['Balance', x.balance_usd === null ? null : `$${num(x.balance_usd, 2)}`],
    ['Top-up memo', x.topup_memo],
    ['Approved', x.approved_at ? when(x.approved_at) : null],
  ]
  return (
    <Card title={x.company ?? short(x.owner)} aside={x.owner.startsWith('C') ? <Link to={`/users/${x.owner}`} className="font-mono text-xs text-dim hover:text-fg">{short(x.owner)}</Link> : <span className="font-mono text-xs text-dim">{short(x.owner)}</span>}>
      <dl className="grid gap-x-6 gap-y-2 p-4 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-dim">{k}</dt>
            <dd className="[overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
      {!x.apps.length && <p className="border-t border-line px-4 py-3 text-[13px] text-dim">No apps yet.</p>}
      {x.apps.map((a) => (
        <div key={a.id} className="border-t border-line p-4 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">
              {a.name}
              {a.revoked_at && <span className="ml-2 rounded-md border border-bad/40 px-1.5 text-[11px] font-medium text-bad">Revoked</span>}
            </p>
            {!a.revoked_at && can(role, 'review') && (
              <Button variant="danger" onClick={() => void revoke(a.id, a.name)}>
                Revoke key
              </Button>
            )}
          </div>
          <dl className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {(
              [
                ['API key', `${a.key_prefix}…`],
                ['Read key', a.read_key_prefix && `${a.read_key_prefix}…`],
                ['Origins', a.origins?.join?.(', ') ?? String(a.origins ?? '')],
                ['Paid to', a.settlement_address ?? x.owner],
                ['Fee paid by', a.fee_paid_by],
                ['Webhook', a.webhook_url],
                ['Created', ago(a.created_at)],
              ] as const
            )
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-dim">{k}</dt>
                  <dd className="font-mono text-xs [overflow-wrap:anywhere]">{v}</dd>
                </div>
              ))}
          </dl>
          <p className="mt-2 text-xs text-dim">
            {a.usage.length ? `Last 30 days: ${a.usage.map((u) => `${u.metric} ${u.count}${Number(u.amount) ? ` (${num(u.amount, 4)})` : ''}`).join(', ')}` : 'No use in the last 30 days.'}
          </p>
        </div>
      ))}
      {!!x.topups.length && (
        <p className="border-t border-line px-4 py-3 text-xs text-dim">Latest top-ups: {x.topups.map((t) => `$${num(t.usd, 2)} ${ago(t.created_at)}`).join(', ')}</p>
      )}
    </Card>
  )
}
