import { api } from '../lib/api'
import { when } from '../lib/format'
import { Card, ErrorBox, Pill, SkCard, SkRows, SkTable, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'

/** The server's database, cache and settings (no secrets), and table sizes. */
export default function System() {
  const s = useLoad(() => api.system(), [])
  if (s.error) return <ErrorBox error={s.error} onRetry={s.reload} />
  if (!s.data)
    return (
      <>
        <PageHead title="Server and database" sub="Health, settings and sizes. Secrets are never shown here." />
        <div className="grid gap-6 lg:grid-cols-2">
          <SkCard />
          <SkCard>
            <SkRows rows={6} />
          </SkCard>
          <SkCard className="lg:col-span-2">
            <SkTable cols={4} rows={6} />
          </SkCard>
        </div>
      </>
    )
  const d = s.data
  return (
    <>
      <PageHead title="Server and database" sub="Health, settings and sizes. Secrets are never shown here." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Health">
          <dl className="divide-y divide-line text-sm">
            <div className="flex items-center justify-between gap-3 px-5 py-3">
              <dt>Database</dt>
              <dd>{d.db.ok ? <Pill tone="ok">ok · {String(d.db.ms)} ms</Pill> : <Pill tone="bad">{String(d.db.error)}</Pill>}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-5 py-3">
              <dt>Redis</dt>
              <dd>{d.redis.ok ? <Pill tone="ok">ok · {String(d.redis.ms)} ms</Pill> : <Pill tone="bad">{String(d.redis.error)}</Pill>}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-5 py-3">
              <dt>Database size</dt>
              <dd className="tabular-nums">{d.db.bytes ? `${(Number(d.db.bytes) / 1_048_576).toFixed(1)} MB` : '—'}</dd>
            </div>
            <div className="px-5 py-3">
              <dt className="text-xs text-dim">Version</dt>
              <dd className="mt-1 text-xs [overflow-wrap:anywhere]">{String(d.db.version ?? '—')}</dd>
            </div>
          </dl>
        </Card>
        <Card title="Settings">
          <dl className="divide-y divide-line text-sm">
            {Object.entries(d.config).map(([k, v]) => (
              <div key={k} className="flex items-start justify-between gap-3 px-5 py-2.5">
                <dt className="text-dim">{k}</dt>
                <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{Array.isArray(v) ? v.join(', ') || '—' : <Value k={k} v={v as never} />}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card title="Tables">
          <ul className="max-h-[28rem] divide-y divide-line overflow-y-auto text-sm">
            {d.tables.map((t) => (
              <li key={t.name} className="flex justify-between gap-3 px-5 py-2">
                <span className="font-mono text-xs">{t.name}</span>
                <span className="tabular-nums text-dim">{Number(t.rows).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title={`Migrations (${d.migrations.length})`}>
          <ul className="max-h-[28rem] divide-y divide-line overflow-y-auto text-sm">
            {d.migrations.map((m) => (
              <li key={m.name} className="flex flex-wrap justify-between gap-x-3 px-5 py-2">
                <span className="font-mono text-xs">{m.name}</span>
                <span className="text-xs text-dim">{when(m.applied_at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  )
}
