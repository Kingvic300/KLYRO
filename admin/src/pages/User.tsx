import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { api } from '../lib/api'
import { explorer, num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { DataTable } from '../components/DataTable'
import { Card, CopyText, ErrorBox, Sk, SkCard, SkTable, cx, useLoad } from '../components/ui'
import { Fields } from '../components/Value'

/** One wallet: who it is, what it holds, and every record that mentions it, by table. */
export default function User() {
  const { address = '' } = useParams()
  const { resources, network } = useAdmin()
  const u = useLoad(() => api.user(address), [address])
  const tabs = resources.filter((r) => r.address && r.key !== 'users' && (u.data?.counts[r.key] ?? 0) > 0)
  const [tab, setTab] = useState<string | null>(null)
  const current = tabs.find((t) => t.key === tab) ?? tabs[0]

  return (
    <>
      <Link to="/r/users" className="mb-4 inline-flex items-center gap-1.5 text-sm text-dim hover:text-fg">
        <ArrowLeft className="size-4" /> Users
      </Link>
      {u.error ? (
        <ErrorBox error={u.error} onRetry={u.reload} />
      ) : !u.data ? (
        <div className="space-y-6" role="status" aria-label="Loading">
          <div>
            <Sk className="h-8 w-56" />
            <Sk className="mt-3 h-3.5 w-80 max-w-full" />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <SkCard />
            <SkCard />
          </div>
          <SkCard>
            <SkTable cols={4} rows={5} />
          </SkCard>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{String(u.data.account.username ?? 'Klyro wallet')}</h1>
            <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2 text-sm text-dim">
              <CopyText value={address} className="font-mono text-xs [&>span]:whitespace-normal [&>span]:[overflow-wrap:anywhere]" />
              <a href={explorer(network, 'account', address)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
                Explorer <ExternalLink className="size-3" />
              </a>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="card p-4">
              <p className="micro">USDC</p>
              <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{u.data.balances?.exists === false ? '—' : num(u.data.balances?.usdc, 2)}</p>
            </div>
            <div className="card p-4">
              <p className="micro">XLM</p>
              <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{u.data.balances?.exists === false ? '—' : num(u.data.balances?.xlm, 2)}</p>
            </div>
            <div className="card p-4">
              <p className="micro">Fees owed (USDC)</p>
              <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{num(u.data.account.fees_owed_usdc ?? 0, 4)}</p>
            </div>
          </div>
          {u.data.balances?.exists === null && <p className="text-sm text-dim">Balances could not be read from the network right now.</p>}
          <Card title="Profile">
            <Fields row={u.data.account} network={network} />
          </Card>
          <Card title="Records">
            {!tabs.length ? (
              <p className="p-5 text-sm text-dim">Nothing else mentions this wallet yet.</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-1 border-b border-line p-3">
                  {tabs.map((t) => (
                    <button key={t.key} onClick={() => setTab(t.key)} className={cx('rounded-full px-3 py-1.5 text-sm', current?.key === t.key ? 'bg-fg text-ink' : 'text-dim hover:bg-raise hover:text-fg')}>
                      {t.label} <span className="tabular-nums opacity-70">{u.data!.counts[t.key]}</span>
                    </button>
                  ))}
                </div>
                {current && <DataTable key={current.key} info={current} address={address} network={network} urlState={false} columns={5} />}
              </>
            )}
          </Card>
        </div>
      )}
    </>
  )
}
