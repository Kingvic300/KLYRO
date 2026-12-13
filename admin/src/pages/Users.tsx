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

const AVATAR = ['from-acid to-pink', 'from-blue to-violet', 'from-teal to-blue', 'from-violet to-pink', 'from-amber to-acid', 'from-mint to-teal']

/** A person's initial on a colour that stays theirs, picked from the wallet address. */
export function Avatar({ u, size = 'md' }: { u: Row; size?: 'md' | 'lg' }) {
  const letter = (s(u.name) || s(u.username) || '?')[0]!.toUpperCase()
  const tone = AVATAR[[...s(u.address)].reduce((n, c) => n + c.charCodeAt(0), 0) % AVATAR.length]
  return <span className={cx('grid shrink-0 place-items-center rounded-full bg-gradient-to-br font-display font-bold text-white', tone, size === 'lg' ? 'size-14 text-xl' : 'size-12 text-lg')}>{letter}</span>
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
      <div className="mb-4 space-y-3">
        <label className="relative block max-w-xl">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-blue" />
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, @username, email, phone or wallet address" aria-label="Search users" className="h-11 w-full rounded-full border border-line-strong bg-panel pr-4 pl-11 text-[14px] placeholder:text-faint focus:border-blue focus:ring-3 focus:ring-blue/20 focus:outline-none" />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {Object.entries({ '': { label: 'Everyone' }, ...SHOW }).map(([k, v]) => (
            <button key={k} aria-pressed={f === k} onClick={() => keep({ show: k })} className={cx('rounded-full border px-3 py-1 text-[13px] font-medium', f === k ? 'border-blue bg-blue/10 text-blue' : 'border-line-strong text-dim hover:text-fg')}>
              {v.label}
            </button>
          ))}
          <button onClick={() => keep({ sort: sp.get('sort') === 'asc' ? '' : 'asc' })} className="ml-auto text-[13px] text-dim hover:text-fg">
            {sp.get('sort') === 'asc' ? 'Oldest first' : 'Newest first'}
          </button>
        </div>
      </div>

      {page.error ? (
        <ErrorBox error={page.error} onRetry={page.reload} />
      ) : !page.data ? (
        <Card>
          <SkList rows={8} />
        </Card>
      ) : !page.data.items.length ? (
        <Empty text={q ? `No one matches “${q}”.` : 'No wallets here.'} />
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {page.data.items.map((u) => (
              <li key={s(u.address)}>
                <Link to={`/users/${s(u.address)}`} className={cx('card flex h-full flex-col gap-4 p-4 transition-colors hover:border-blue/50', !!u.locked && '!border-bad/50')}>
                  <span className="flex items-center gap-3">
                    <Avatar u={u} />
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] font-semibold">{displayName(u)}</span>
                      <span className="block truncate text-xs text-dim">
                        {s(u.name) && s(u.username) ? `@${s(u.username)} ` : ''}
                        <span className="font-mono">{short(s(u.address))}</span>
                      </span>
                    </span>
                  </span>
                  <span className="min-w-0 space-y-1 text-[13px]">
                    <span className="flex min-w-0 items-center gap-2">
                      <Mail className="size-3.5 shrink-0 text-violet" />
                      <span className={cx('truncate', !s(u.email) && 'text-faint')}>{s(u.email) || 'No email'}</span>
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <Phone className="size-3.5 shrink-0 text-teal" />
                      <span className={cx('truncate', !s(u.phone) && 'text-faint')}>{s(u.phone) || 'No phone'}</span>
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    <Check ok={!!u.email_verified_at} label="Email" />
                    <Check ok={!!u.nin_verified_at} label="NIN" />
                    {Number(u.fees_owed_usdc ?? 0) > 0 && <span className="rounded-md border border-amber/40 bg-amber/10 px-1.5 py-0.5 text-[12px] font-medium text-amber">Owes {num(u.fees_owed_usdc, 4)} USDC</span>}
                    {!!u.locked && <span className="rounded-md border border-bad/40 bg-bad/10 px-1.5 py-0.5 text-[12px] font-medium text-bad">Locked</span>}
                  </span>
                  <span className="mt-auto flex justify-between border-t border-line pt-3 text-xs text-dim">
                    <span title={when(u.created_at)}>Joined {ago(u.created_at)}</span>
                    <span title={u.last_active_at ? when(u.last_active_at) : undefined}>{u.last_active_at ? `Active ${ago(u.last_active_at)}` : 'Not active yet'}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-[13px] text-dim">
            <span className="num">
              {offset + 1}–{offset + page.data.items.length} of {total.toLocaleString()}
            </span>
            <div className="flex gap-2">
              <Button disabled={offset === 0} onClick={() => go(Math.max(0, offset - PAGE))}>
                <ChevronLeft className="size-4" /> Newer
              </Button>
              <Button disabled={offset + PAGE >= total} onClick={() => go(offset + PAGE)}>
                Older <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </>
      )}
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
