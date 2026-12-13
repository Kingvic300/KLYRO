import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { BadgeCheck, ExternalLink } from 'lucide-react'
import { api } from '../lib/api'
import { explorer, label, num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { DataTable } from '../components/DataTable'
import { Card, CopyText, ErrorBox, Sk, SkCard, SkTable, Stat, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { Avatar, displayName } from './Users'
import { PageHead } from './Shell'

/** Profile fields shown at the top in their own places, so the details list skips them. */
const HEAD = new Set(['address', 'name', 'username', 'fees_owed_usdc'])

/** One wallet: who it is, what it holds, and every record that mentions it. */
export default function User() {
  const { address = '' } = useParams()
  const { resources, network } = useAdmin()
  const u = useLoad(() => api.user(address), [address])
  const tabs = resources.filter((r) => r.address && r.key !== 'users' && (u.data?.counts[r.key] ?? 0) > 0)
  const [tab, setTab] = useState<string | null>(null)
  const current = tabs.find((t) => t.key === tab) ?? tabs[0]
  const crumb = (
    <Link to="/r/users" className="hover:text-fg">
      Users
    </Link>
  )

  if (u.error)
    return (
      <>
        <PageHead title="Wallet" crumb={crumb} />
        <ErrorBox error={u.error} onRetry={u.reload} />
      </>
    )
  if (!u.data)
    return (
      <div className="space-y-4" role="status" aria-label="Loading">
        <div className="flex items-center gap-4">
          <Sk className="size-14 rounded-full" />
          <div className="space-y-2">
            <Sk className="h-6 w-48" />
            <Sk className="h-3.5 w-72 max-w-full" />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <Sk key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <SkCard>
          <SkTable cols={4} rows={5} />
        </SkCard>
      </div>
    )

  const a = u.data.account
  const b = u.data.balances
  const gone = b?.exists === false
  const fees = Number(a.fees_owed_usdc ?? 0)
  const details = Object.entries(a).filter(([k]) => !HEAD.has(k))

  return (
    <>
      <div className="mb-1.5 text-[12px] text-dim">{crumb}</div>
      <header className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar u={{ ...a, address }} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[22px] font-semibold tracking-tight sm:text-2xl">{displayName(a)}</h1>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-dim">
            {!!a.name && !!a.username && <span>@{String(a.username)}</span>}
            <CopyText value={address} className="font-mono text-xs [&>span]:whitespace-normal [&>span]:[overflow-wrap:anywhere]" />
            <a href={explorer(network, 'account', address)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
              Explorer <ExternalLink className="size-3" />
            </a>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge ok={!!a.email_verified_at} label="Email verified" off="Email not verified" />
          <Badge ok={!!a.nin_verified_at} label="NIN verified" off="NIN not checked" />
          {!!a.phone && <Badge ok label="Phone verified" off="" />}
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="USDC" value={gone ? '—' : num(b?.usdc, 2)} sub={gone ? 'Not on the network yet' : b?.exists === null ? 'Could not read the network' : undefined} />
        <Stat label="XLM" value={gone ? '—' : num(b?.xlm, 2)} />
        <Stat label="Fees owed" value={`${num(fees, 4)} USDC`} tone={fees > 0 ? 'warn' : undefined} sub={fees > 0 ? 'Collected from their next payment' : 'Nothing owed'} />
      </div>

      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <Card title="Details">
          <dl className="divide-y divide-line">
            {details.map(([k, v]) => (
              <div key={k} className="flex items-start justify-between gap-4 px-4 py-2.5">
                <dt className="shrink-0 text-[13px] text-dim">{label(k)}</dt>
                <dd className="min-w-0 text-right text-[13px] [overflow-wrap:anywhere]">
                  <Value k={k} v={v} network={network} />
                </dd>
              </div>
            ))}
          </dl>
        </Card>

        <Card title="Records">
          {!tabs.length ? (
            <p className="p-4 text-sm text-dim">Nothing else mentions this wallet yet.</p>
          ) : (
            <>
              <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line px-3 pt-2">
                {tabs.map((t) => {
                  const on = current?.key === t.key
                  return (
                    <button
                      key={t.key}
                      role="tab"
                      aria-selected={on}
                      onClick={() => setTab(t.key)}
                      className={cx('-mb-px shrink-0 border-b-2 px-2.5 pb-2 text-[13px] whitespace-nowrap', on ? 'border-acid font-semibold text-fg' : 'border-transparent text-dim hover:text-fg')}
                    >
                      {t.label} <span className="text-faint num">{u.data!.counts[t.key]}</span>
                    </button>
                  )
                })}
              </div>
              {current && <DataTable key={current.key} info={current} address={address} network={network} urlState={false} columns={5} />}
            </>
          )}
        </Card>
      </div>
    </>
  )
}

function Badge({ ok, label, off }: { ok: boolean; label: string; off: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[12px] font-medium', ok ? 'border-mint/30 text-mint' : 'border-line text-dim')}>
      {ok && <BadgeCheck className="size-3.5" />}
      {ok ? label : off}
    </span>
  )
}
