/** Developers page: who is asking for access, then every Klyro Connect developer. A row opens the developer's own page. */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronRight, Search } from 'lucide-react'
import { api, type Developer, type Row } from '../lib/api'
import { ago, num, short } from '../lib/format'
import { Actions } from '../components/Actions'
import { Spark, last30 } from '../components/Spark'
import { Card, Empty, ErrorBox, SkList, cx, useLoad } from '../components/ui'
import { PageHead } from './Shell'

/** What a developer is called: their company, else a contact, else their wallet. */
export const devName = (x: Developer) => x.company || x.contact || short(x.owner)
export const total = (x: Developer, f: (a: Developer['apps'][number]) => number) => x.apps.reduce((n, a) => n + f(a), 0)
export const used = (a: Developer['apps'][number], metric: string) => a.usage.find((u) => u.metric === metric)?.count ?? 0
/** Klyro's fees from these apps, as text: one amount per coin, never added together. */
export function earnedOf(list: Developer[], key: 'total' | 'recent' = 'total') {
  const by = new Map<string, number>()
  for (const x of list) for (const a of x.apps) for (const e of a.earned ?? []) by.set(e.asset, (by.get(e.asset) ?? 0) + Number(e[key]))
  return [...by].filter(([, n]) => n > 0).map(([asset, n]) => `${num(n, 5)} ${asset}`).join(' + ') || '0 USDC'
}
/** Calls a day over 30 days, all their apps together. */
export function callsOf(x: Developer) {
  const by = new Map<string, number>()
  for (const a of x.apps) for (const c of a.calls ?? []) by.set(c.day, (by.get(c.day) ?? 0) + c.n)
  return last30([...by].map(([day, n]) => ({ day, n })))
}

/** A developer's mark: the first letter on a colour that is always the same for them. */
export function DevMark({ x, className }: { x: Developer; className?: string }) {
  const hue = [...x.owner].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 6
  return <span className={cx('grid shrink-0 place-items-center font-display font-semibold text-white', ['bg-[#2f5bd8]', 'bg-[#6d43d6]', 'bg-[#0b7c72]', 'bg-[#a8560a]', 'bg-[#b52a66]', 'bg-[#b93c12]'][hue], className ?? 'size-11 rounded-xl text-lg')}>{devName(x)[0]!.toUpperCase()}</span>
}

const TH = 'pt-1 pb-3 text-sm font-medium text-dim'

export default function Developers() {
  const d = useLoad(() => api.developers(), [])
  const open = useNavigate()
  const [q, setQ] = useState('')
  const n = q.trim().toLowerCase()
  const items = d.data?.items.filter((x) => !n || JSON.stringify([x.owner, x.company, x.email, x.contact, x.apps.map((a) => [a.name, a.id, a.key_prefix])]).toLowerCase().includes(n))
  return (
    <>
      <PageHead title="Developers" sub="Who builds on Klyro, the people they bring, and what goes wrong for them." />
      <Requests />
      {d.data && (
        <section className="night mb-6 flex flex-wrap items-end justify-between gap-x-10 gap-y-4 p-6 sm:p-8">
          <div>
            <h2 className="text-sm font-medium text-dim">Klyro has made from developers</h2>
            <p className="mt-2 text-3xl leading-none font-semibold tracking-[-0.03em] num sm:text-[40px]">{earnedOf(d.data.items)}</p>
          </div>
          <p className="max-w-md text-sm text-dim">{earnedOf(d.data.items, 'recent')} in the last 30 days. Fees kept on payments, naira orders, payouts, bills and swaps their apps made, less any given back.</p>
        </section>
      )}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-4">
          <h2 className="font-display text-lg font-semibold tracking-[-0.02em]">With access</h2>
          <label className="relative w-full sm:w-80">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Company, email, app or wallet" aria-label="Search developers" className="h-10 w-full rounded-full bg-raise pr-4 pl-10 text-sm placeholder:text-dim focus:ring-2 focus:ring-acid focus:outline-none" />
          </label>
        </div>
        {d.error ? (
          <ErrorBox error={d.error} onRetry={d.reload} />
        ) : !items ? (
          <SkList rows={4} />
        ) : !items.length ? (
          <Empty text={n ? `No developer matches “${q.trim()}”.` : 'No developers yet. Approve a request and they show up here.'} />
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-line text-left">
                <th className={cx(TH, 'pl-5')}>Developer</th>
                <th className={cx(TH, 'hidden pr-8 text-right sm:table-cell')}>Wallets created</th>
                <th className={cx(TH, 'hidden lg:table-cell')}>API calls, 30 days</th>
                <th className={cx(TH, 'hidden pr-8 text-right md:table-cell')}>You earned</th>
                <th className={cx(TH, 'hidden pr-8 text-right md:table-cell')}>Failed, 7 days</th>
                <th className="w-12">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.map((x) => {
                const calls = callsOf(x)
                const sum = calls.reduce((a, c) => a + c.n, 0)
                const failed = total(x, (a) => a.failures.reduce((k, f) => k + f.count, 0))
                const live = x.apps.filter((a) => !a.revoked_at)
                const wallets = total(x, (a) => a.wallets)
                return (
                  <tr key={x.owner} onClick={() => open(`/developers/${x.owner}`)} className="group cursor-pointer transition-colors hover:bg-raise/45">
                    <td className="py-4 pr-4 pl-5">
                      <div className="flex min-w-0 items-center gap-4">
                        <DevMark x={x} />
                        <div className="min-w-0">
                          <Link to={`/developers/${x.owner}`} onClick={(e) => e.stopPropagation()} className="text-base font-semibold [overflow-wrap:anywhere] group-hover:underline">
                            {devName(x)}
                          </Link>
                          <p className="text-sm text-dim [overflow-wrap:anywhere]">{live.length ? live.map((a) => a.name).join(', ') : x.apps.length ? 'Every key revoked' : 'No app yet'}</p>
                          {total(x, (a) => a.unchosen) > 0 && <p className="mt-1 text-sm font-medium text-warn">Naira orders don’t say who gets the USDC</p>}
                          <p className="mt-1 text-sm text-dim sm:hidden">
                            <b className="font-semibold text-fg num">{wallets}</b> wallets, <b className="font-semibold text-fg num">{sum}</b> calls
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="hidden py-4 pr-8 text-right sm:table-cell">
                      <span className="text-xl font-semibold num">{wallets.toLocaleString()}</span>
                    </td>
                    <td className="hidden py-4 lg:table-cell">
                      <span className="flex items-center gap-5">
                        <span className="w-14 text-right text-base font-semibold num">{sum.toLocaleString()}</span>
                        <Spark values={calls.map((c) => c.n)} label={`${sum} calls in 30 days`} />
                      </span>
                    </td>
                    <td className="hidden py-4 pr-8 text-right text-base font-semibold num md:table-cell">{earnedOf([x])}</td>
                    <td className={cx('hidden py-4 pr-8 text-right text-base font-semibold num md:table-cell', failed ? 'text-bad' : 'text-faint')}>{num(failed, 0)}</td>
                    <td className="pr-4">
                      <ChevronRight aria-hidden className="size-5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </Card>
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
    <div className="mb-6 space-y-6 empty:hidden">
      {d.error ? (
        <ErrorBox error={d.error} onRetry={d.reload} />
      ) : !d.data ? (
        <Card title="Asking for access">
          <SkList rows={2} avatar={false} />
        </Card>
      ) : (
        <>
          {!!d.data.pending.items.length && (
          <Card title={d.data.pending.total === 1 ? 'One developer is asking for access' : `${d.data.pending.total} developers are asking for access`}>
            <RequestList rows={d.data.pending.items} changed={d.reload} />
          </Card>
          )}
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
          <li key={String(r.id)} className="space-y-4 p-5 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="min-w-0 font-display text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{text(r.company) ?? text(r.name)}</h3>
              <p className="text-xs text-dim">
                {reviewed && r.status === 'approved' ? `Approved ${ago(reviewed)}` : `Asked ${ago(String(r.created_at))}`}
                {expired && <span className="ml-2 font-semibold text-warn">Code expired</span>}
              </p>
            </div>
            {text(r.use_case) && <p className="max-w-3xl text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{text(r.use_case)}</p>}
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
