import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { BadgeCheck, ChevronLeft, ChevronRight, Mail, Phone, Search } from 'lucide-react'
import { api, type Row } from '../lib/api'
import { ago, num, short, when } from '../lib/format'
import { Button, Card, Empty, ErrorBox, SkList, cx, useLoad } from '../components/ui'
import { PageHead } from './Shell'

const PAGE = 50
const s = (v: unknown) => (v === null || v === undefined || v === '' ? '' : String(v))

/** Who someone is, for a list: their name, else their username, else their wallet. */
export const displayName = (u: Row) => s(u.name) || (s(u.username) ? `@${s(u.username)}` : '') || 'Unnamed wallet'

export function Avatar({ u, size = 'md' }: { u: Row; size?: 'md' | 'lg' }) {
  const letter = (s(u.name) || s(u.username) || '?')[0]!.toUpperCase()
  return <span className={cx('grid shrink-0 place-items-center rounded-full border border-line bg-raise font-display font-semibold text-fg', size === 'lg' ? 'size-14 text-xl' : 'size-9 text-[14px]')}>{letter}</span>
}

const SHOW: Record<string, { label: string; filters?: Record<string, string> }> = {
  unverified: { label: 'Email not verified', filters: { email_checked: 'false' } },
  nin: { label: 'NIN checked', filters: { nin_checked: 'true' } },
  fees: { label: 'Owes fees', filters: { owes_fees: 'true' } },
  locked: { label: 'Locked', filters: { locked: 'true' } },
}

/** Every Klyro wallet, as people. Search by name, username, email, phone or address. */
export default function Users() {
  const [sp, setSp] = useSearchParams()
  const q = sp.get('q') ?? ''
  const offset = Number(sp.get('offset') ?? 0)
  const [typed, setTyped] = useState(q)
  useEffect(() => {
    const t = setTimeout(() => typed.trim() !== q && keep({ q: typed.trim() }), 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])
  const f = sp.get('show') ?? ''
  const page = useLoad(() => api.browse('users', { q, offset, limit: PAGE, filters: SHOW[f]?.filters, sort: sp.get('sort') === 'asc' ? 'asc' : 'desc' }), [q, offset, f, sp.get('sort')])
  const keep = (next: Record<string, string>) => {
    const all = { q, show: f, sort: sp.get('sort') ?? '', offset: '', ...next }
    setSp(Object.fromEntries(Object.entries(all).filter(([, v]) => v)), { replace: true })
  }
  const total = page.data?.total ?? 0
  const go = (o: number) => keep({ offset: o ? String(o) : '' })

  return (
    <>
      <PageHead title="Users" sub={page.data ? `${total.toLocaleString()} ${q ? 'matching' : 'Klyro wallets'}. Open one to see everything about it.` : 'Every Klyro wallet.'} />
      <Card>
        <div className="border-b border-line p-3">
          <label className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="Name, @username, email, phone or wallet address"
              aria-label="Search users"
              className="h-10 w-full rounded-lg border border-line-strong bg-panel pr-3 pl-9 text-[14px] placeholder:text-faint focus:border-acid-ink focus:ring-3 focus:ring-acid/15 focus:outline-none"
            />
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            {Object.entries({ '': { label: 'Everyone' }, ...SHOW }).map(([k, v]) => (
              <button key={k} aria-pressed={f === k} onClick={() => keep({ show: k })} className={cx('rounded-md px-2.5 py-1 text-[13px]', f === k ? 'bg-raise font-semibold' : 'text-dim hover:text-fg')}>
                {v.label}
              </button>
            ))}
            <button onClick={() => keep({ sort: sp.get('sort') === 'asc' ? '' : 'asc' })} className="ml-auto rounded-md px-2.5 py-1 text-[13px] text-dim hover:text-fg">
              {sp.get('sort') === 'asc' ? 'Oldest first' : 'Newest first'}
            </button>
          </div>
        </div>

        {page.error ? (
          <ErrorBox error={page.error} onRetry={page.reload} />
        ) : !page.data ? (
          <SkList rows={8} />
        ) : !page.data.items.length ? (
          <Empty text={q ? `No one matches “${q}”.` : 'No wallets yet.'} />
        ) : (
          <>
            <div className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,2fr)_minmax(0,1.3fr)_7rem_6rem_6rem] gap-4 border-b border-line bg-ink/50 px-4 py-2 text-xs font-medium text-dim lg:grid">
              <span>Person</span>
              <span>Contact</span>
              <span>Checks</span>
              <span className="text-right">Fees owed</span>
              <span className="text-right">Joined</span>
              <span className="text-right">Last active</span>
            </div>
            <ul className="divide-y divide-line">
              {page.data.items.map((u) => (
                <li key={s(u.address)}>
                  <Link to={`/users/${s(u.address)}`} className="grid items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-raise/60 lg:grid-cols-[minmax(0,2.2fr)_minmax(0,2fr)_minmax(0,1.3fr)_7rem_6rem_6rem]">
                    <span className="flex min-w-0 items-center gap-3">
                      <Avatar u={u} />
                      <span className="min-w-0">
                        <span className="block truncate text-[14px] font-semibold">
                          {displayName(u)}
                          {!!u.locked && <span className="ml-2 rounded-md border border-bad/40 px-1.5 text-[11px] font-medium text-bad">Locked</span>}
                        </span>
                        <span className="block truncate text-xs text-dim">
                          {s(u.name) && s(u.username) ? `@${s(u.username)} · ` : ''}
                          <span className="font-mono">{short(s(u.address))}</span>
                        </span>
                      </span>
                    </span>
                    <span className="min-w-0 space-y-0.5 pl-12 text-[13px] lg:pl-0">
                      {s(u.email) && (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Mail className="size-3.5 shrink-0 text-faint" />
                          <span className="truncate">{s(u.email)}</span>
                        </span>
                      )}
                      {s(u.phone) && (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Phone className="size-3.5 shrink-0 text-faint" />
                          <span className="truncate">{s(u.phone)}</span>
                        </span>
                      )}
                      {!s(u.email) && !s(u.phone) && <span className="text-faint">No contact</span>}
                    </span>
                    <span className="flex flex-wrap gap-1.5 pl-12 lg:pl-0">
                      <Check ok={!!u.email_verified_at} label="Email" />
                      <Check ok={!!u.nin_verified_at} label="NIN" />
                    </span>
                    <span className={cx('hidden text-right text-[13px] num lg:block', Number(u.fees_owed_usdc ?? 0) > 0 ? 'font-semibold text-warn' : 'text-faint')}>{Number(u.fees_owed_usdc ?? 0) > 0 ? `${num(u.fees_owed_usdc, 4)} USDC` : '—'}</span>
                    <span className="hidden text-right text-[13px] text-dim lg:block" title={when(u.created_at)}>
                      {ago(u.created_at)}
                    </span>
                    <span className="hidden text-right text-[13px] text-dim lg:block" title={u.last_active_at ? when(u.last_active_at) : undefined}>
                      {u.last_active_at ? ago(u.last_active_at) : '—'}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[13px] text-dim">
              <span className="num">
                {offset + 1}–{offset + page.data.items.length} of {total.toLocaleString()}
              </span>
              <div className="flex gap-2">
                <Button className="h-8" disabled={offset === 0} onClick={() => go(Math.max(0, offset - PAGE))}>
                  <ChevronLeft className="size-4" /> Newer
                </Button>
                <Button className="h-8" disabled={offset + PAGE >= total} onClick={() => go(offset + PAGE)}>
                  Older <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </>
  )
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[12px] font-medium', ok ? 'border-mint/30 text-mint' : 'border-line text-faint')}>
      {ok && <BadgeCheck className="size-3.5" />}
      {label}
      {!ok && ' not checked'}
    </span>
  )
}
