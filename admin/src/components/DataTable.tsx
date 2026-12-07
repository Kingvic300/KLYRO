import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowDownUp, ChevronLeft, ChevronRight, Download, RefreshCw, Search, X } from 'lucide-react'
import { api, type ResourceInfo, type Row } from '../lib/api'
import { download, label, toCsv } from '../lib/format'
import { Actions, hasActions } from './Actions'
import { Button, Drawer, Empty, ErrorBox, Input, Select, SkTable, useLoad } from './ui'
import { Fields, Value } from './Value'

const PAGE = 50

/**
 * A table of one resource with search, filters, a date range, paging and CSV export. State lives in
 * the URL (when `urlState`), so a filtered view can be shared as a link. On phones each row is a card.
 */
export function DataTable({ info, address, network, urlState = true, columns = 6 }: { info: ResourceInfo; address?: string; network?: string | null; urlState?: boolean; columns?: number }) {
  const [params, setParams] = useSearchParams()
  const [local, setLocal] = useState(new URLSearchParams())
  const sp = urlState ? params : local
  const set = (k: string, v: string | null) => {
    const next = new URLSearchParams(sp)
    if (v) next.set(k, v)
    else next.delete(k)
    if (k !== 'offset') next.delete('offset')
    if (urlState) setParams(next, { replace: true })
    else setLocal(next)
  }
  const q = sp.get('q') ?? ''
  const [typed, setTyped] = useState(q)
  useEffect(() => setTyped(q), [q])
  useEffect(() => {
    const t = setTimeout(() => typed !== q && set('q', typed.trim() || null), 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])
  const offset = Number(sp.get('offset') ?? 0)
  const sort = sp.get('sort') === 'asc' ? 'asc' : 'desc'
  const from = sp.get('from') ?? ''
  const to = sp.get('to') ?? ''
  const filters = Object.fromEntries(info.filters.map((f) => [f, sp.get(`f.${f}`) ?? '']).filter(([, v]) => v))
  const key = JSON.stringify([info.key, address, q, offset, sort, from, to, filters])

  const page = useLoad(() => api.browse(info.key, { q, address, offset, limit: PAGE, sort, from: from || undefined, to: to ? new Date(new Date(to).getTime() + 86_400_000).toISOString().slice(0, 10) : undefined, filters }), [key])
  const facets = useLoad(() => (info.filters.length ? api.facets(info.key) : Promise.resolve({})), [info.key])
  const [open, setOpen] = useState<Row | null>(null)
  const [exporting, setExporting] = useState(false)

  const shown = useMemo(() => info.columns.filter((c) => !(address && c === info.address)).slice(0, columns), [info, address, columns])
  const total = page.data?.total ?? 0
  const anyFilter = q || from || to || Object.keys(filters).length > 0

  const exportCsv = async () => {
    setExporting(true)
    try {
      // Up to 2,000 rows of the current view, 200 at a time.
      const rows: Row[] = []
      for (let o = 0; o < Math.min(total, 2000); o += 200) rows.push(...(await api.browse(info.key, { q, address, offset: o, limit: 200, sort, from: from || undefined, to: to || undefined, filters })).items)
      download(`klyro-${info.key}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows, info.columns))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="min-w-0">
      <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:flex-wrap lg:items-end">
        <label className="relative block min-w-0 flex-1 lg:min-w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={`Search ${info.label.toLowerCase()}…`} aria-label="Search" className="h-10 w-full rounded-xl border border-line-strong bg-ink pr-3 pl-9 text-sm focus:border-acid-ink focus:outline-none" />
        </label>
        <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-end">
          {info.filters.map((f) => (
            <Select
              key={f}
              className="sm:w-44"
              value={filters[f] ?? ''}
              onChange={(v) => set(`f.${f}`, v || null)}
              options={[{ value: '', label: `${label(f)}: all` }, ...((facets.data as Record<string, { value: string | null; n: number }[]> | null)?.[f] ?? []).map((x) => ({ value: x.value ?? '(none)', label: `${x.value ?? '(none)'} · ${x.n}` }))]}
            />
          ))}
          {info.time && (
            <>
              <Input type="date" aria-label="From" value={from} onChange={(e) => set('from', e.target.value || null)} className="sm:w-40" />
              <Input type="date" aria-label="To" value={to} onChange={(e) => set('to', e.target.value || null)} className="sm:w-40" />
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {anyFilter && (
            <Button variant="quiet" onClick={() => (urlState ? setParams(new URLSearchParams(), { replace: true }) : setLocal(new URLSearchParams()), setTyped(''))}>
              <X className="size-4" /> Clear
            </Button>
          )}
          <Button variant="quiet" onClick={() => set('sort', sort === 'desc' ? 'asc' : null)} title="Change order">
            <ArrowDownUp className="size-4" /> {sort === 'desc' ? 'Newest' : 'Oldest'}
          </Button>
          <Button variant="quiet" onClick={page.reload} aria-label="Refresh">
            <RefreshCw className="size-4" />
          </Button>
          <Button variant="quiet" busy={exporting} disabled={!total} onClick={exportCsv}>
            <Download className="size-4" /> CSV
          </Button>
        </div>
      </div>

      {page.error ? (
        <ErrorBox error={page.error} onRetry={page.reload} />
      ) : !page.data ? (
        <SkTable cols={Math.min(shown.length || 5, 6)} />
      ) : page.data.items.length === 0 ? (
        <Empty text={anyFilter ? 'Nothing matches these filters.' : `No ${info.label.toLowerCase()} yet.`} />
      ) : (
        <>
          {/* Phones: one card per row. */}
          <ul className="divide-y divide-line md:hidden">
            {page.data.items.map((r, i) => (
              <li key={i}>
                <div role="button" tabIndex={0} onClick={() => setOpen(r)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(r))} className="block w-full cursor-pointer space-y-1.5 px-4 py-3 text-left hover:bg-raise">
                  {shown.slice(0, 5).map((c) => (
                    <div key={c} className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
                      <span className="shrink-0 text-xs text-dim">{label(c)}</span>
                      <span className="min-w-0 text-right">
                        <Value k={c} v={r[c]} network={network} />
                      </span>
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          {/* Larger screens: a table. */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-dim">
                  {shown.map((c) => (
                    <th key={c} className="px-4 py-2.5 font-medium whitespace-nowrap">
                      {label(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {page.data.items.map((r, i) => (
                  <tr key={i} onClick={() => setOpen(r)} className="cursor-pointer align-top hover:bg-raise">
                    {shown.map((c) => (
                      <td key={c} className="max-w-[18rem] px-4 py-2.5">
                        <Value k={c} v={r[c]} network={network} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-dim">
            <span>
              {offset + 1}–{offset + page.data.items.length} of {total.toLocaleString()}
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" className="h-9" disabled={offset === 0} onClick={() => set('offset', offset - PAGE > 0 ? String(offset - PAGE) : null)}>
                <ChevronLeft className="size-4" /> Newer
              </Button>
              <Button variant="ghost" className="h-9" disabled={offset + PAGE >= total} onClick={() => set('offset', String(offset + PAGE))}>
                Older <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </>
      )}

      {open && (
        <Drawer
          title={info.label.replace(/s$/, '')}
          sub={<Value k={info.columns[0]} v={open[info.columns[0]]} network={network} />}
          onClose={() => setOpen(null)}
          footer={
            hasActions(info.key, open) ? (
              <Actions
                resource={info.key}
                row={open}
                done={() => {
                  setOpen(null)
                  page.reload()
                }}
              />
            ) : undefined
          }
        >
          <Fields row={open} network={network} />
        </Drawer>
      )}
    </div>
  )
}

