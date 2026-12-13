import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Search } from 'lucide-react'
import { api, type LogRow } from '../lib/api'
import { num, when } from '../lib/format'
import { Button, Card, ErrorBox, SkList, Stat, cx, useLoad } from '../components/ui'
import { PageHead } from './Shell'

const KINDS = [['', 'All'], ['request', 'Requests'], ['app', 'App'], ['security', 'Refused'], ['error', 'Errors']] as const
const DOT = { info: 'bg-faint', warn: 'bg-warn', error: 'bg-bad' }

/** What the server did, newest first. Secrets are removed before anything is stored. */
export default function ServerLog() {
  const [sp, setSp] = useSearchParams()
  const get = (k: string) => sp.get(k) ?? ''
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(sp)
    if (v) next.set(k, v)
    else next.delete(k)
    setSp(next, { replace: true })
  }
  const [typed, setTyped] = useState(get('q'))
  useEffect(() => {
    const t = setTimeout(() => typed.trim() !== get('q') && set('q', typed.trim()), 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])
  const query = { kind: get('kind'), level: get('level'), q: get('q'), request: get('request') }
  const stats = useLoad(() => api.logStats(), [])
  const first = useLoad(() => api.logs(query), [sp.toString()])
  const [older, setOlder] = useState<{ for: string; items: LogRow[]; end: boolean }>({ for: '', items: [], end: false })
  const mine = older.for === sp.toString() ? older : { items: [], end: false }
  const items = [...(first.data?.items ?? []), ...mine.items]
  const more = async () => {
    const r = await api.logs({ ...query, before: items.at(-1)!.id })
    setOlder({ for: sp.toString(), items: [...mine.items, ...r.items], end: r.items.length < 100 })
  }
  const s = stats.data
  const max = Math.max(1, ...(s?.series.map((h) => h.requests) ?? []))

  return (
    <>
      <PageHead title="Server logs" sub="The last 14 days. Keys, tokens and codes are removed before a line is stored.">
        <Button onClick={() => (stats.reload(), first.reload(), setOlder({ for: '', items: [], end: false }))}>Refresh</Button>
      </PageHead>
      {s && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat label="Requests, 24 hours" value={s.requests.toLocaleString()} sub={`${s.client_errors} were refused (4xx)`} />
            <Stat label="Server errors" value={s.server_errors.toLocaleString()} sub={s.requests ? `${num((s.server_errors / s.requests) * 100, 2)}% of requests` : 'No requests'} />
            <Stat label="Response time" value={`${s.p95} ms`} sub={`95th percentile, median ${s.p50} ms`} />
            <Stat label="Blocked sign-ins and calls" value={s.security.toLocaleString()} sub="401, 403 and 429" />
            <Stat label="Open errors" value={s.openErrors.toLocaleString()} sub="Grouped by cause" to="/errors" />
          </div>
          <Card className="mt-3" title="Requests by hour, errors in red">
            <div className="flex h-20 items-end gap-[3px] p-4" aria-hidden>
              {s.series.map((h) => (
                <div key={h.hour} title={`${when(h.hour)}: ${h.requests} requests, ${h.errors} errors`} className="flex h-full flex-1 flex-col justify-end">
                  {!!h.errors && <div className="h-1.5 bg-bad" />}
                  <div className={h.requests ? 'bg-fg/60' : 'bg-line'} style={{ height: `${Math.max(3, (h.requests / max) * 85)}%` }} />
                </div>
              ))}
            </div>
          </Card>
        </>
      )}
      <Card className="mt-4">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          {KINDS.map(([v, l]) => (
            <button key={v} aria-pressed={get('kind') === v} onClick={() => set('kind', v)} className={cx('rounded-md px-2.5 py-1 text-[13px]', get('kind') === v ? 'bg-raise font-semibold' : 'text-dim hover:text-fg')}>
              {l}
            </button>
          ))}
          <select aria-label="Level" value={get('level')} onChange={(e) => set('level', e.target.value)} className="h-9 rounded-lg border border-line-strong bg-panel px-2.5 text-[13px]">
            <option value="">Any level</option>
            <option value="info">Info</option>
            <option value="warn">Warning</option>
            <option value="error">Error</option>
          </select>
          <label className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search message, path or wallet" aria-label="Search logs" className="h-9 w-full rounded-lg border border-line-strong bg-panel pr-3 pl-9 text-[13px]" />
          </label>
          {get('request') && <Button onClick={() => set('request', '')}>Showing one request. Show all</Button>}
        </div>
        {first.error ? (
          <ErrorBox error={first.error} onRetry={first.reload} />
        ) : !first.data ? (
          <SkList rows={10} avatar={false} />
        ) : !items.length ? (
          <p className="px-4 py-8 text-center text-[13px] text-dim">No log lines match.</p>
        ) : (
          <ul className="divide-y divide-line font-mono text-xs">
            {items.map((l) => (
              <li key={l.id}>
                <details>
                  <summary className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-2 hover:bg-raise/50 sm:grid-cols-[auto_8rem_minmax(0,1fr)_4rem]">
                    <span className={cx('size-2 rounded-full', DOT[l.level])} aria-label={l.level} />
                    <span className="hidden text-dim sm:block">{when(l.at)}</span>
                    <span className={cx('truncate', l.level === 'error' && 'text-bad')}>{l.message}</span>
                    <span className="text-right text-dim">{l.ms === null ? '' : `${l.ms} ms`}</span>
                  </summary>
                  <div className="space-y-2 bg-raise/30 px-4 py-3">
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {when(l.at)} {l.message}
                    </p>
                    {Object.keys(l.meta ?? {}).length > 0 && <pre className="overflow-x-auto">{JSON.stringify(l.meta, null, 2)}</pre>}
                    {l.stack && <pre className="max-h-64 overflow-auto rounded-lg border border-line bg-panel p-3">{l.stack}</pre>}
                    {l.request_id && !get('request') && (
                      <button onClick={() => set('request', l.request_id!)} className="font-semibold text-acid-ink hover:underline">
                        Show everything from this request
                      </button>
                    )}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
        {first.data?.items.length === 100 && !mine.end && (
          <div className="border-t border-line p-3 text-center">
            <Button onClick={() => void more()}>Older lines</Button>
          </div>
        )}
      </Card>
    </>
  )
}
