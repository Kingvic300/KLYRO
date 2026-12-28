import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowDownUp, ChevronLeft, ChevronRight, Download, Search, X } from 'lucide-react'
import { api, type ResourceInfo, type Row } from '../lib/api'
import { download, label, toCsv } from '../lib/format'
import { Actions, hasActions } from './Actions'
import { Button, Empty, ErrorBox, Input, Select, SkTable, cx, useLoad } from './ui'
import { Value } from './Value'

const PAGE = 50

/**
 * A table of one resource with search, filters, a date range, paging and CSV export. State lives in
 * the URL (when `urlState`), so a filtered view can be shared as a link. On phones each row is a card.
 */
export function DataTable({ info, address, network, urlState = true, columns = 6, fixed, toolbar = true }: { info: ResourceInfo; address?: string; network?: string | null; urlState?: boolean; columns?: number; fixed?: Record<string, string>; toolbar?: boolean }) {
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
  const filters: Record<string, string> = { ...Object.fromEntries(info.filters.map((f) => [f, sp.get(`f.${f}`) ?? '']).filter(([, v]) => v)), ...fixed }
  const choosable = info.filters.filter((f) => !fixed?.[f])
  const key = JSON.stringify([info.key, address, q, offset, sort, from, to, filters])

  const page = useLoad(() => api.browse(info.key, { q, address, offset, limit: PAGE, sort, from: from || undefined, to: to ? new Date(new Date(to).getTime() + 86_400_000).toISOString().slice(0, 10) : undefined, filters }), [key])
  const facets = useLoad(() => (info.filters.length ? api.facets(info.key) : Promise.resolve({})), [info.key])
  // The row whose details are open under it; there is no modal.
  const [open, setOpen] = useState<number | null>(null)
  // New rows close it, unless the same record is still in the same place (a note being typed survives a refresh).
  const before = useRef<Row[]>([])
  useEffect(() => {
    const was = before.current
    const now = page.data?.items ?? []
    before.current = now
    const id = (r?: Row) => r && (r.id ?? r.op_id ?? r.address)
    setOpen((o) => (o !== null && id(now[o]) !== undefined && id(now[o]) === id(was[o]) ? o : null))
  }, [page.data])
  const toggle = (i: number) => setOpen((o) => (o === i ? null : i))
  const detail = (r: Row) => (
    <RowDetail
      info={info}
      row={r}
      network={network}
      onClose={() => setOpen(null)}
      done={() => {
        setOpen(null)
        page.reload()
      }}
    />
  )
  const [exporting, setExporting] = useState(false)

  const shown = useMemo(() => info.columns.filter((c) => !(address && (c === info.address || c === 'who'))).slice(0, columns), [info, address, columns])
  const total = page.data?.total ?? 0
  const anyFilter = q || from || to || Object.keys(filters).some((f) => !fixed?.[f])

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
      {toolbar && <div className="flex flex-col gap-2 border-b border-line px-4 py-3 lg:flex-row lg:flex-wrap lg:items-center">
        <label className="relative block min-w-0 flex-1 lg:min-w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={`Search ${info.label.toLowerCase()}`} aria-label="Search" className="h-10 w-full rounded-xl bg-panel pr-3 pl-8.5 text-sm ring-1 ring-inset ring-line placeholder:text-faint hover:ring-line-strong focus:ring-2 focus:ring-acid/40 focus:outline-none" />
        </label>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          {choosable.map((f) => (
            <Select
              key={f}
              className="sm:w-40"
              value={filters[f] ?? ''}
              onChange={(v) => set(`f.${f}`, v || null)}
              options={[{ value: '', label: `${label(f)}: all` }, ...((facets.data as Record<string, { value: string | null; n: number }[]> | null)?.[f] ?? []).map((x) => ({ value: x.value ?? '(none)', label: `${x.value ?? '(none)'}, ${x.n}` }))]}
            />
          ))}
          {info.time && (
            <>
              <Input type="date" aria-label="From" title="From" value={from} onChange={(e) => set('from', e.target.value || null)} className="min-w-0 flex-1 sm:w-36 sm:flex-none" />
              <Input type="date" aria-label="To" title="To" value={to} onChange={(e) => set('to', e.target.value || null)} className="min-w-0 flex-1 sm:w-36 sm:flex-none" />
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {anyFilter && (
            <Button variant="quiet" onClick={() => (urlState ? setParams(new URLSearchParams(), { replace: true }) : setLocal(new URLSearchParams()), setTyped(''))}>
              <X className="size-4" /> Clear
            </Button>
          )}
          <Button variant="quiet" onClick={() => set('sort', sort === 'desc' ? 'asc' : null)} title="Change order">
            <ArrowDownUp className="size-4" /> {sort === 'desc' ? 'Newest' : 'Oldest'}
          </Button>
          <Button variant="quiet" busy={exporting} disabled={!total} onClick={exportCsv}>
            <Download className="size-4" /> CSV
          </Button>
        </div>
      </div>}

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
                <div role="button" tabIndex={0} aria-expanded={open === i} onClick={() => toggle(i)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle(i))} className={cx('block w-full cursor-pointer space-y-1.5 px-4 py-3 text-left hover:bg-raise', open === i && 'bg-raise')}>
                  {shown.slice(0, 5).map((c) => (
                    <div key={c} className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
                      <span className="shrink-0 text-xs text-dim">{label(c)}</span>
                      <span className="min-w-0 text-right">
                        <Value k={c} v={r[c]} network={network} />
                      </span>
                    </div>
                  ))}
                </div>
                {open === i && detail(r)}
              </li>
            ))}
          </ul>
          {/* Larger screens: a table. */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-dim">
                  <th className="w-8" />
                  {shown.map((c) => (
                    <th key={c} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                      {label(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {page.data.items.map((r, i) => (
                  <Fragment key={i}>
                    <tr
                      tabIndex={0}
                      aria-expanded={open === i}
                      onClick={() => toggle(i)}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle(i))}
                      className={cx('cursor-pointer align-middle focus-visible:bg-raise focus-visible:outline-none', open === i ? 'bg-raise/70' : 'hover:bg-raise/50')}
                    >
                      <td className="py-3 pl-3 text-faint">
                        <ChevronRight className={cx('size-4 transition-transform', open === i && 'rotate-90 text-fg')} />
                      </td>
                      {shown.map((c) => (
                        <td key={c} className="max-w-[18rem] px-3 py-3">
                          <Value k={c} v={r[c]} network={network} />
                        </td>
                      ))}
                    </tr>
                    {open === i && (
                      <tr className="bg-raise/40">
                        <td colSpan={shown.length + 1} className="p-0">
                          {detail(r)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-sm text-dim">
            <span className="num">
              <b className="font-semibold text-fg">
                {offset + 1}–{offset + page.data.items.length}
              </b>{' '}
              of {total.toLocaleString()}
            </span>
            <div className="flex gap-1">
              <Button variant="ghost" aria-label="Newer" title="Newer" className="!size-10 !px-0" disabled={offset === 0} onClick={() => set('offset', offset - PAGE > 0 ? String(offset - PAGE) : null)}>
                <ChevronLeft className="size-4" />
              </Button>
              <Button variant="ghost" aria-label="Older" title="Older" className="!size-10 !px-0" disabled={offset + PAGE >= total} onClick={() => set('offset', String(offset + PAGE))}>
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </>
      )}

    </div>
  )
}


/** A row's every field, opened in place under the row, with what staff can do to it beside them. */
function RowDetail({ info, row, network, onClose, done }: { info: ResourceInfo; row: Row; network?: string | null; onClose: () => void; done: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [onClose])
  const actions = hasActions(info.key, row)
  return (
    <div ref={ref} className="border-y border-line bg-panel px-4 py-5 md:px-6 md:pl-10">
      <div className={cx('grid gap-6', actions && 'xl:grid-cols-[minmax(0,1fr)_22rem]')}>
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 2xl:grid-cols-3">
          {Object.entries(row).map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-sm text-dim">{label(k)}</dt>
              <dd className="mt-1 min-w-0 text-sm [overflow-wrap:anywhere]">
                <Value k={k} v={v} network={network} full />
              </dd>
            </div>
          ))}
        </dl>
        {actions && (
          <div className="rounded-2xl bg-raise/50 p-5 xl:self-start">
            <p className="mb-4 font-display text-base font-semibold">What you can do</p>
            <Actions resource={info.key} row={row} done={done} />
          </div>
        )}
      </div>
    </div>
  )
}
