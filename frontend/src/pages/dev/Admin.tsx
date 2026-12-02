import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Clock, Inbox, KeyRound, Mail, RefreshCw, Search, ShieldCheck, Users, XCircle } from 'lucide-react'
import { DevShell } from './DevShell'
import { Button, CopyText, Field, Panel, Skeleton, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { devAdmin, type AccessRequest } from '../../lib/stellar'

const TOKEN = 'klyro.adminToken'
type Status = AccessRequest['status']
const STATUS: Record<Status, { label: string; icon: typeof Clock; tone: string }> = {
  pending: { label: 'Waiting', icon: Clock, tone: 'text-warn bg-warn/10' },
  approved: { label: 'Approved', icon: KeyRound, tone: 'text-acid-ink bg-acid/15' },
  redeemed: { label: 'Using it', icon: CheckCircle2, tone: 'text-mint bg-mint/12' },
  rejected: { label: 'Rejected', icon: XCircle, tone: 'text-bad bg-bad/10' },
}
const ORDER: Status[] = ['pending', 'approved', 'redeemed', 'rejected']
const ago = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86_400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86_400)} d ago`
}

/** Staff: review developer access requests. The admin token stays in this tab only. */
export default function Admin() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN) ?? '')
  return <DevShell>{token ? <Review token={token} onSignOut={() => (sessionStorage.removeItem(TOKEN), setToken(''))} /> : <SignIn onToken={(t) => (sessionStorage.setItem(TOKEN, t), setToken(t))} />}</DevShell>
}

function SignIn({ onToken }: { onToken: (t: string) => void }) {
  const [input, setInput] = useState('')
  return (
    <div className="grid min-h-[70dvh] items-center gap-10 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <div className="max-w-xl">
        <span className="inline-flex items-center gap-2 rounded-full bg-raise px-3 py-1 text-xs font-medium text-dim">
          <ShieldCheck className="size-3.5" /> Klyro staff
        </span>
        <h1 className="mt-4 font-display text-5xl font-semibold tracking-tight">Staff review</h1>
        <p className="mt-4 text-lg text-dim">Decide who gets developer access to Klyro.</p>
        <ul className="mt-8 space-y-4 text-sm">
          {[
            [Inbox, 'See every request', 'Company, contact, website and what they plan to build.'],
            [KeyRound, 'Approve with an invite code', 'Klyro emails a one-time code. It unlocks the console for one Klyro wallet and expires in 30 days.'],
            [XCircle, 'Or decline politely', 'Add a note and the applicant is told by email.'],
          ].map(([Icon, t, d]) => {
            const I = Icon as typeof Inbox
            return (
              <li key={t as string} className="flex gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-raise">
                  <I className="size-4" />
                </span>
                <span>
                  <span className="block font-medium">{t as string}</span>
                  <span className="text-dim">{d as string}</span>
                </span>
              </li>
            )
          })}
        </ul>
      </div>
      <Panel label="Sign in" aside={<ShieldCheck className="size-3.5 text-dim" />}>
        <form
          className="space-y-4 p-6"
          onSubmit={(e) => {
            e.preventDefault()
            if (input.length >= 24) onToken(input)
          }}
        >
          <Field label="Admin token" type="password" autoComplete="off" value={input} onChange={(e) => setInput(e.target.value.trim())} />
          <Button variant="primary" type="submit" className="h-12 w-full" disabled={input.length < 24}>
            Continue
          </Button>
          <p className="text-xs text-dim">The server's ADMIN_TOKEN. It stays in this browser tab and is forgotten when you close it.</p>
        </form>
      </Panel>
    </div>
  )
}

function Review({ token, onSignOut }: { token: string; onSignOut: () => void }) {
  const [all, setAll] = useState<AccessRequest[] | null>(null)
  const [tab, setTab] = useState<Status>('pending')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const [codes, setCodes] = useState<Record<string, { code: string; emailed: boolean }>>({})

  const load = useCallback(() => {
    devAdmin.list(token).then(
      (r) => setAll(r.items),
      (e: Error & { status?: number }) => {
        toast.error('Could not load requests', e.message)
        if (e.status === 401) onSignOut()
        setAll([])
      },
    )
  }, [token, onSignOut])
  useEffect(load, [load])

  const counts = useMemo(() => Object.fromEntries(ORDER.map((s) => [s, (all ?? []).filter((r) => r.status === s).length])) as Record<Status, number>, [all])
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (all ?? []).filter((r) => r.status === tab && (!needle || `${r.company} ${r.name} ${r.email} ${r.website ?? ''}`.toLowerCase().includes(needle)))
  }, [all, tab, q])
  const current = shown.find((r) => r.id === sel) ?? shown[0] ?? null

  const decide = async (r: AccessRequest, approve: boolean, note: string) => {
    try {
      if (approve) {
        const out = await devAdmin.approve(token, r.id, note || undefined)
        setCodes((c) => ({ ...c, [r.id]: { code: out.code, emailed: out.emailed } }))
        toast.success('Approved', out.emailed ? `Invite code emailed to ${r.email}.` : 'Email is not set up: send the code yourself.')
        setTab('approved')
        setSel(r.id)
      } else {
        await devAdmin.reject(token, r.id, note || undefined)
        toast.success('Declined', `${r.company} was told by email.`)
      }
      load()
    } catch (e) {
      toast.error('Not saved', (e as Error).message)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-semibold tracking-tight">Developer requests</h1>
          <p className="mt-1 text-dim">Approve to email a one-time invite code; decline with a note.</p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => (setAll(null), load())}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
          <Button variant="quiet" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      </div>

      {/* Counts, which are also the filters */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {ORDER.map((s) => {
          const S = STATUS[s]
          return (
            <button
              key={s}
              onClick={() => (setTab(s), setSel(null))}
              aria-pressed={tab === s}
              className={cx('card flex items-center gap-4 p-4 text-left transition-colors', tab === s ? 'ring-2 ring-fg' : 'hover:border-line-strong')}
            >
              <span className={cx('grid size-10 place-items-center rounded-xl', S.tone)}>
                <S.icon className="size-5" />
              </span>
              <span>
                <span className="block font-display text-2xl font-semibold tabular-nums">{all ? counts[s] : '·'}</span>
                <span className="text-sm text-dim">{S.label}</span>
              </span>
            </button>
          )
        })}
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        {/* The list */}
        <Panel>
          <div className="border-b border-line p-3">
            <label className="flex h-10 items-center gap-2 rounded-xl border border-line-strong bg-ink px-3 text-sm">
              <Search className="size-4 text-dim" />
              <input aria-label="Search requests" placeholder="Search company, name or email" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 bg-transparent outline-none" />
            </label>
          </div>
          {!all ? (
            <div className="space-y-3 p-4">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <Empty tab={tab} searching={!!q.trim()} />
          ) : (
            <ul className="max-h-[65dvh] divide-y divide-line overflow-y-auto">
              {shown.map((r) => (
                <li key={r.id}>
                  <button onClick={() => setSel(r.id)} className={cx('flex w-full items-center gap-3 px-4 py-3 text-left transition-colors', current?.id === r.id ? 'bg-raise' : 'hover:bg-raise/50')}>
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-acid font-display font-bold text-on-acid">{r.company[0]?.toUpperCase()}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{r.company}</span>
                      <span className="block truncate text-xs text-dim">
                        {r.name} · {r.email}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-faint">{ago(r.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {/* The selected request */}
        {current ? <Detail key={current.id} r={current} code={codes[current.id]} onDecide={decide} /> : all && <div className="hidden xl:block" />}
      </div>
    </div>
  )
}

function Empty({ tab, searching }: { tab: Status; searching: boolean }) {
  const apply = `${location.origin}/developers/apply`
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-raise">
        <Users className="size-5 text-dim" />
      </span>
      {searching ? (
        <p className="text-sm text-dim">No request matches that search.</p>
      ) : tab === 'pending' ? (
        <>
          <p className="font-medium">No requests waiting</p>
          <p className="max-w-sm text-sm text-dim">Developers apply here. Share the link:</p>
          <CopyText value={apply} className="font-mono text-xs" />
        </>
      ) : (
        <p className="text-sm text-dim">Nothing {STATUS[tab].label.toLowerCase()} yet.</p>
      )}
    </div>
  )
}

function Detail({ r, code, onDecide }: { r: AccessRequest; code?: { code: string; emailed: boolean }; onDecide: (r: AccessRequest, approve: boolean, note: string) => Promise<void> }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const S = STATUS[r.status]
  const act = async (approve: boolean) => {
    setBusy(true)
    await onDecide(r, approve, note.trim())
    setBusy(false)
  }
  return (
    <Panel>
      <div className="space-y-6 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-3xl font-semibold tracking-tight">{r.company}</h2>
            <p className="mt-1 text-sm text-dim">
              {r.name} ·{' '}
              <a href={`mailto:${r.email}`} className="inline-flex items-center gap-1 underline underline-offset-2">
                <Mail className="size-3.5" /> {r.email}
              </a>
              {r.website && (
                <>
                  {' '}
                  ·{' '}
                  <a href={r.website} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
                    {r.website.replace(/^https?:\/\//, '')}
                  </a>
                </>
              )}
            </p>
          </div>
          <span className={cx('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium', S.tone)}>
            <S.icon className="size-3.5" /> {S.label}
          </span>
        </div>

        <div>
          <p className="micro mb-2">What they'll build</p>
          <p className="rounded-2xl bg-raise px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap">{r.useCase}</p>
        </div>

        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="micro">Expected volume</dt>
            <dd className="mt-1">{r.volume ?? 'Not given'}</dd>
          </div>
          <div>
            <dt className="micro">Asked</dt>
            <dd className="mt-1">{new Date(r.createdAt).toLocaleString()}</dd>
          </div>
          <div>
            <dt className="micro">{r.redeemedAt ? 'Using it since' : 'Reviewed'}</dt>
            <dd className="mt-1">{r.redeemedAt ? new Date(r.redeemedAt).toLocaleString() : r.reviewedAt ? new Date(r.reviewedAt).toLocaleString() : 'Not yet'}</dd>
          </div>
        </dl>
        {r.note && <p className="text-sm text-dim">Note sent: {r.note}</p>}

        {code && (
          <div className="rounded-2xl border border-acid/40 bg-acid/10 p-4">
            <p className="micro mb-1">Invite code issued now</p>
            <CopyText value={code.code} className="font-mono text-xl font-semibold" />
            <p className="mt-1 text-xs text-dim">{code.emailed ? `Emailed to ${r.email}.` : 'Email is not set up on the server: send this code yourself.'}</p>
          </div>
        )}

        {(r.status === 'pending' || r.status === 'approved') && (
          <div className="space-y-3 border-t border-line pt-5">
            <Field label="Note to the applicant (optional)" placeholder="Shown in the email" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" className="h-11" disabled={busy} onClick={() => act(true)}>
                <KeyRound className="size-4" /> {r.status === 'approved' ? 'Send a new code' : 'Approve and email a code'}
              </Button>
              <Button variant="danger" className="h-11" disabled={busy} onClick={() => act(false)}>
                Decline
              </Button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  )
}
