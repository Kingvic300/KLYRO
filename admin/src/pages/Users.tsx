/** Users page: every Klyro wallet as a person, with search, filters and checks. */
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowDownUp, BadgeCheck, ChevronLeft, ChevronRight, Lock, Search } from 'lucide-react'
import { api, type Row } from '../lib/api'
import { ago, num, short, when } from '../lib/format'
import { Card, Empty, ErrorBox, SkList, cx, useLoad } from '../components/ui'
import { PageHead } from './Shell'

const PAGE = 50
const s = (v: unknown) => (v === null || v === undefined || v === '' ? '' : String(v))

/** Who someone is, for a list: their name, else their username, else their wallet. */
export const displayName = (u: Row) => s(u.name) || (s(u.username) ? `@${s(u.username)}` : '') || 'Unnamed wallet'

/** A person's initial. */
export function Avatar({ u, size = 'md' }: { u: Row; size?: 'md' | 'lg' }) {
  const letter = (s(u.name) || s(u.username) || '?')[0]!.toUpperCase()
  // A steady soft colour per person, so a long list is easier to scan.
  const hue = [...s(u.address)].reduce((a, c) => a + c.charCodeAt(0), 0) % 6
  const tint = ['bg-blue/12 text-blue', 'bg-violet/12 text-violet', 'bg-teal/12 text-teal', 'bg-amber/12 text-amber', 'bg-pink/12 text-pink', 'bg-acid/12 text-acid-ink'][hue]
  return <span className={cx('grid shrink-0 place-items-center rounded-full font-display font-semibold', tint, size === 'lg' ? 'size-14 text-xl' : 'size-9 text-sm')}>{letter}</span>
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
  const open = useNavigate()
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

  const TH = 'py-2.5 text-[11px] font-semibold tracking-wider text-faint uppercase'
  return (
    <>
      <PageHead title="Users" sub={page.data ? `${total.toLocaleString()} ${q || f ? 'matching' : 'Klyro wallets'}. Open one to see everything about it.` : 'Every Klyro wallet.'} />
      <Card>
        <div role="tablist" aria-label="Show" className="flex items-center gap-5 overflow-x-auto border-b border-line px-4">
          {Object.entries({ '': { label: 'Everyone' }, ...SHOW }).map(([k, v]) => {
            const on = f === k
            return (
              <button key={k} role="tab" aria-selected={on} onClick={() => keep({ show: k })} className={cx('relative h-11 shrink-0 px-1 text-[13px] font-medium transition-colors', on ? 'text-fg' : 'text-dim hover:text-fg')}>
                {v.label}
                {on && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-acid" />}
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <label className="relative min-w-56 flex-1 sm:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, username, email, phone or wallet" aria-label="Search users" className="h-9 w-full rounded-lg bg-panel pr-3 pl-9 text-[13px] ring-1 ring-inset ring-line placeholder:text-faint focus:ring-line-strong focus:outline-none" />
          </label>
          <button onClick={() => keep({ sort: sp.get('sort') === 'asc' ? '' : 'asc' })} className="ml-auto flex h-9 items-center gap-1.5 rounded-lg px-2 text-[13px] text-dim hover:bg-raise hover:text-fg">
            <ArrowDownUp className="size-3.5" />
            {sp.get('sort') === 'asc' ? 'Oldest first' : 'Newest first'}
          </button>
        </div>

        <div className="overflow-x-auto">
          {page.error ? (
            <ErrorBox error={page.error} onRetry={page.reload} />
          ) : !page.data ? (
            <SkList rows={8} />
          ) : !page.data.items.length ? (
            <Empty text={q ? `No one matches “${q}”. Try a different search or filter.` : 'No wallets here.'} />
          ) : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-line bg-raise/40 text-left">
                  <th className={cx(TH, 'px-4')}>Person</th>
                  <th className={cx(TH, 'hidden lg:table-cell')}>Phone</th>
                  <th className={cx(TH, 'hidden md:table-cell')}>Checks</th>
                  <th className={cx(TH, 'hidden text-right xl:table-cell')}>Fees owed</th>
                  <th className={cx(TH, 'hidden text-right xl:table-cell')}>Joined</th>
                  <th className={cx(TH, 'hidden pl-6 text-right sm:table-cell')}>Last active</th>
                  <th className={cx(TH, 'w-px px-4 whitespace-nowrap')}>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {page.data.items.map((u) => (
                  <tr key={s(u.address)} onClick={() => open(`/users/${s(u.address)}`)} className="cursor-pointer transition-colors hover:bg-raise/50">
                    <td className="max-w-0 px-4 py-3 sm:max-w-[22rem]">
                      <Link to={`/users/${s(u.address)}`} onClick={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-3">
                        <Avatar u={u} />
                        <span className="min-w-0">
                          <span className="block truncate text-[14px] font-semibold">{displayName(u)}</span>
                          <span className="block max-w-[18rem] truncate text-xs text-dim">{s(u.email) || short(s(u.address))}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="hidden py-3 num lg:table-cell">{s(u.phone) || <span className="text-faint">—</span>}</td>
                    <td className="hidden py-3 md:table-cell">
                      <span className="flex gap-1.5">
                        <Check ok={!!u.email_verified_at} label="Email" />
                        <Check ok={!!u.nin_verified_at} label="NIN" />
                      </span>
                    </td>
                    <td className="hidden py-3 text-right num xl:table-cell">{Number(u.fees_owed_usdc ?? 0) > 0 ? <span className="font-semibold text-warn">{num(u.fees_owed_usdc, 4)} USDC</span> : <span className="text-faint">—</span>}</td>
                    <td className="hidden py-3 text-right text-dim xl:table-cell" title={when(u.created_at)}>
                      {ago(u.created_at)}
                    </td>
                    <td className="hidden py-3 pl-6 text-right text-dim sm:table-cell">{u.last_active_at ? ago(u.last_active_at) : <span className="text-faint">Never</span>}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {u.locked ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-bad/10 px-2 py-0.5 text-xs font-semibold text-bad">
                          <Lock className="size-3" /> Locked
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-dim">
                          <span className="size-1.5 rounded-full bg-dot-ok" /> Active
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {!!page.data?.items.length && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[13px] text-dim">
            <span className="num">
              <b className="font-semibold text-fg">
                {offset + 1}–{offset + page.data.items.length}
              </b>{' '}
              of {total.toLocaleString()}
            </span>
            <span className="flex gap-1">
              <button aria-label="Previous page" disabled={offset === 0} onClick={() => go(Math.max(0, offset - PAGE))} className={PAGER}>
                <ChevronLeft className="size-4" />
              </button>
              <button aria-label="Next page" disabled={offset + PAGE >= total} onClick={() => go(offset + PAGE)} className={PAGER}>
                <ChevronRight className="size-4" />
              </button>
            </span>
          </div>
        )}
      </Card>
    </>
  )
}

const PAGER = 'grid size-8 place-items-center rounded-lg ring-1 ring-inset ring-line hover:bg-raise disabled:opacity-40 disabled:hover:bg-transparent'

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={cx('inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium', ok ? 'bg-mint/10 text-mint' : 'text-faint ring-1 ring-inset ring-line')}>
      {ok && <BadgeCheck className="size-3.5" />}
      {label}
      {!ok && <span className="sr-only"> not checked</span>}
    </span>
  )
}
