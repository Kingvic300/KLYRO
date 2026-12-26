/** Developers page: who is asking for access, then every Klyro Connect developer with their account, apps, keys, usage and top-ups. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Search } from 'lucide-react'
import { api, type Developer, type Row } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, num, short, when } from '../lib/format'
import { can } from '../lib/roles'
import { Actions } from '../components/Actions'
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
      <Requests />
      <h2 className="mb-3 font-display text-lg font-semibold">Developers with access</h2>
      <label className="relative mb-5 block max-w-md">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Company, email, app or wallet" aria-label="Search developers" className="h-9 w-full rounded-lg bg-panel pr-3 pl-9 text-[13px] ring-1 ring-inset ring-line placeholder:text-faint focus:ring-line-strong focus:outline-none" />
      </label>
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
        <div className="space-y-5">
          {items.map((x) => (
            <One key={x.owner} x={x} changed={d.reload} />
          ))}
        </div>
      )}
    </>
  )
}

const CODE_DAYS = 30

/** People asking for access, oldest first, then those approved who have not used their code yet. */
function Requests() {
  const d = useLoad(async () => {
    const [pending, approved] = await Promise.all((['pending', 'approved'] as const).map((status) => api.browse('dev_requests', { filters: { status }, limit: 200, sort: 'asc' })))
    return { pending, approved }
  }, [])
  return (
    <div className="mb-8 space-y-5">
      {d.error ? (
        <ErrorBox error={d.error} onRetry={d.reload} />
      ) : !d.data ? (
        <Card title="Asking for access">
          <SkList rows={2} avatar={false} />
        </Card>
      ) : (
        <>
          <Card title="Asking for access" aside={<span className="text-xs text-dim num">{d.data.pending.total}</span>}>
            {d.data.pending.items.length ? <RequestList rows={d.data.pending.items} changed={d.reload} /> : <p className="px-5 py-6 text-[13px] text-dim">No one is waiting for an answer.</p>}
          </Card>
          {!!d.data.approved.items.length && (
            <Card title="Approved, code not used yet" aside={<span className="text-xs text-dim num">{d.data.approved.total}</span>}>
              <RequestList rows={d.data.approved.items} changed={d.reload} />
            </Card>
          )}
        </>
      )}
    </div>
  )
}

function RequestList({ rows, changed }: { rows: Row[]; changed: () => void }) {
  const text = (v: unknown) => (v ? String(v) : null)
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => {
        const reviewed = text(r.reviewed_at)
        const expired = r.status === 'approved' && !!reviewed && Date.now() - new Date(reviewed).getTime() > CODE_DAYS * 86_400_000
        const facts: [string, string | null][] = [
          ['Name', text(r.name)],
          ['Email', text(r.email)],
          ['Website', text(r.website)],
          ['Expects', text(r.volume)],
          ['Note', text(r.note)],
        ]
        return (
          <li key={String(r.id)} className="space-y-4 p-5 text-[13px]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="min-w-0 text-[15px] font-semibold [overflow-wrap:anywhere]">{text(r.company) ?? text(r.name)}</h3>
              <p className="text-xs text-dim">
                {reviewed && r.status === 'approved' ? `Approved ${ago(reviewed)}` : `Asked ${ago(String(r.created_at))}`}
                {expired && <span className="ml-2 font-semibold text-warn">Code expired</span>}
              </p>
            </div>
            {text(r.use_case) && <p className="max-w-3xl whitespace-pre-wrap [overflow-wrap:anywhere]">{text(r.use_case)}</p>}
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              {facts.filter(([, v]) => v).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-dim">{k}</dt>
                  <dd className="mt-0.5 [overflow-wrap:anywhere]">{v}</dd>
                </div>
              ))}
            </dl>
            <Actions resource="dev_requests" row={r} done={changed} />
          </li>
        )
      })}
    </ul>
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
    // Prepaid balances ended on 2026-12-24. One still above zero is the developer's money.
    ['Old balance to return', Number(x.balance_usd) > 0 ? `$${num(x.balance_usd, 2)}` : null],
    ['Approved', x.approved_at ? when(x.approved_at) : null],
  ]
  return (
    <Card title={x.company ?? short(x.owner)} aside={x.owner.startsWith('C') ? <Link to={`/users/${x.owner}`} className="font-mono text-xs text-dim hover:text-fg">{short(x.owner)}</Link> : <span className="font-mono text-xs text-dim">{short(x.owner)}</span>}>
      <dl className="grid gap-x-6 gap-y-3 p-5 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-[11px] font-semibold tracking-wider text-faint uppercase">{k}</dt>
            <dd className="mt-0.5 [overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
      {!x.apps.length && <p className="border-t border-line px-5 py-3 text-[13px] text-dim">No apps yet.</p>}
      {x.apps.map((a) => (
        <div key={a.id} className="m-3 mt-0 rounded-xl bg-raise/40 p-4 text-[13px] ring-1 ring-line first-of-type:mt-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">
              {a.name}
              {a.revoked_at && <span className="ml-2 rounded-md bg-bad/10 px-1.5 py-0.5 text-[11px] font-semibold text-bad">Revoked</span>}
            </p>
            {!a.revoked_at && can(role, 'review') && (
              <Button variant="danger" onClick={() => void revoke(a.id, a.name)}>
                Revoke key
              </Button>
            )}
          </div>
          <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2">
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
          <p className="mt-3 border-t border-line pt-2.5 text-xs text-dim">
            {a.usage.length ? `Last 30 days: ${a.usage.map((u) => `${u.metric} ${u.count}${Number(u.amount) ? ` (${num(u.amount, 4)})` : ''}`).join(', ')}` : 'No use in the last 30 days.'}
          </p>
          {!!a.failures.length && (
            <div className="mt-3 border-t border-line pt-2.5">
              <h4 className="text-xs font-semibold">Failed calls, last 7 days</h4>
              <ul className="mt-2 space-y-2.5">
                {a.failures.map((f) => (
                  <li key={`${f.method}${f.path}${f.status}${f.code}`} className="min-w-0 text-xs">
                    <p className="[overflow-wrap:anywhere]">{f.reason ?? 'No reason was recorded.'}</p>
                    <p className="mt-0.5 font-mono text-dim [overflow-wrap:anywhere]">
                      {f.status} {f.code} · {f.method} {f.path.replace('/v1/connect', '')} · {f.count === 1 ? 'once' : `${f.count} times`}, last {ago(f.last_at)}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
      {!!x.topups.length && (
        <p className="border-t border-line px-5 py-3 text-xs text-dim">Latest top-ups: {x.topups.map((t) => `$${num(t.usd, 2)} ${ago(t.created_at)}`).join(', ')}</p>
      )}
    </Card>
  )
}
