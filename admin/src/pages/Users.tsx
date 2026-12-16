import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { BadgeCheck, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { api, type Row } from '../lib/api'
import { ago, num, short, when } from '../lib/format'
import { Button, Empty, ErrorBox, SkList, cx, useLoad } from '../components/ui'
import { PageHead } from './Shell'

const PAGE = 50
const s = (v: unknown) => (v === null || v === undefined || v === '' ? '' : String(v))

/** Who someone is, for a list: their name, else their username, else their wallet. */
export const displayName = (u: Row) => s(u.name) || (s(u.username) ? `@${s(u.username)}` : '') || 'Unnamed wallet'

/** A person's initial. */
export function Avatar({ u, size = 'md' }: { u: Row; size?: 'md' | 'lg' }) {
  const letter = (s(u.name) || s(u.username) || '?')[0]!.toUpperCase()
  return <span className={cx('grid shrink-0 place-items-center rounded-full border border-line bg-raise font-display font-semibold text-fg', size === 'lg' ? 'size-14 text-xl' : 'size-9 text-sm')}>{letter}</span>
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

  return (
    <>
      <PageHead title="Users" sub={page.data ? `${total.toLocaleString()} ${q ? 'matching' : 'Klyro wallets'}. Open one to see everything about it.` : 'Every Klyro wallet.'} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <label className="relative flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-dim" />
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, username, email, phone or wallet" aria-label="Search users" className="h-11 w-full rounded-full bg-panel pr-4 pl-11 ring-1 ring-inset ring-line placeholder:text-dim focus:ring-2 focus:ring-acid focus:outline-none" />
        </label>
        <div className="flex flex-wrap gap-1">
          {Object.entries({ '': { label: 'Everyone' }, ...SHOW }).map(([k, v]) => (
            <button key={k} aria-pressed={f === k} onClick={() => keep({ show: k })} className={cx('h-9 rounded-full px-4 text-sm font-semibold ring-1 ring-inset', f === k ? 'bg-acid text-on-acid ring-acid' : 'bg-panel ring-line hover:ring-dim')}>
              {v.label}
            </button>
          ))}
        </div>
        <button onClick={() => keep({ sort: sp.get('sort') === 'asc' ? '' : 'asc' })} className="text-sm font-semibold text-acid-ink hover:underline sm:ml-auto">
          {sp.get('sort') === 'asc' ? 'Oldest first' : 'Newest first'}
        </button>
      </div>

      <div className="card mt-5 overflow-x-auto">
        {page.error ? (
          <ErrorBox error={page.error} onRetry={page.reload} />
        ) : !page.data ? (
          <SkList rows={8} />
        ) : !page.data.items.length ? (
          <Empty text={q ? `No one matches “${q}”. Try a different search or filter.` : 'No wallets here.'} />
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-line text-left text-sm text-dim">
                <th className="px-5 py-3 font-normal">Person</th>
                <th className="hidden py-3 font-normal lg:table-cell">Phone</th>
                <th className="hidden py-3 font-normal md:table-cell">Checks</th>
                <th className="hidden py-3 text-right font-normal xl:table-cell">Fees owed</th>
                <th className="hidden py-3 text-right font-normal xl:table-cell">Joined</th>
                <th className="hidden py-3 pl-6 text-right font-normal sm:table-cell">Last active</th>
                <th className="w-px px-5 py-3 font-normal whitespace-nowrap">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {page.data.items.map((u) => (
                <tr key={s(u.address)} onClick={() => open(`/users/${s(u.address)}`)} className="cursor-pointer hover:bg-ink">
                  <td className="max-w-0 px-5 py-3 sm:max-w-[22rem]">
                    <Link to={`/users/${s(u.address)}`} onClick={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-3">
                      <Avatar u={u} />
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">{displayName(u)}</span>
                        <span className="block max-w-[18rem] truncate text-sm text-dim">{s(u.email) || short(s(u.address))}</span>
                      </span>
                    </Link>
                  </td>
                  <td className="hidden py-3 lg:table-cell">{s(u.phone) || <span className="text-faint">None</span>}</td>
                  <td className="hidden py-3 md:table-cell">
                    <span className="flex gap-1.5">
                      <Check ok={!!u.email_verified_at} label="Email" />
                      <Check ok={!!u.nin_verified_at} label="NIN" />
                    </span>
                  </td>
                  <td className="hidden py-3 text-right num xl:table-cell">{Number(u.fees_owed_usdc ?? 0) > 0 ? <span className="font-semibold text-warn">{num(u.fees_owed_usdc, 4)} USDC</span> : <span className="text-faint">0</span>}</td>
                  <td className="hidden py-3 text-right text-sm text-dim xl:table-cell" title={when(u.created_at)}>
                    {ago(u.created_at)}
                  </td>
                  <td className="hidden py-3 pl-6 text-right text-sm text-dim sm:table-cell">{u.last_active_at ? ago(u.last_active_at) : 'Never'}</td>
                  <td className="px-5 py-3 text-sm font-semibold whitespace-nowrap">{u.locked ? <span className="text-bad">Locked</span> : 'Active'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {!!page.data?.items.length && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-dim">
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
      )}
    </>
  )
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={cx('inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-semibold', ok ? 'bg-mint/12 text-mint' : 'bg-raise text-dim')}>
      {ok && <BadgeCheck className="size-3.5" />}
      {label}
      {!ok && <span className="sr-only"> not checked</span>}
    </span>
  )
}
