import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowDownUp, ChevronLeft, ChevronRight, Clock, Download, Search, X } from 'lucide-react'
import { api, type Tx } from '../lib/api'
import { CHAINS, TX_TYPE, chainName, num } from '../lib/format'
import { TxList } from '../components/TxList'
import { STATE_DOT } from '../components/TxDrawer'
import { Button, Card, ErrorBox, SkList, cx, toast, useLoad } from '../components/ui'
import { PageHead } from './Shell'

const PAGE = 25
/** The money pages: what each one lists. */
export const VIEWS = {
  all: { title: 'Transactions', sub: 'Every movement of money Klyro records, on every chain.', types: [] as string[] },
  cross: { title: 'Cross-chain', sub: 'Money moving between chains, and the stage each one has reached.', types: ['bridge_out', 'bridge_in', 'cctp', 'move'] },
  deposits: { title: 'Deposits', sub: 'Money coming in and going out: deposits, naira purchases and cash-outs.', types: ['deposit', 'purchase', 'cashout'] },
  bills: { title: 'Bills', sub: 'Airtime, data and other bills paid through Klyro.', types: ['bill'] },
}
const STATES = [['settled', 'Settled'], ['pending', 'Pending'], ['failed', 'Failed'], ['refunded', 'Refunded']] as const
const PICK = 'h-9 rounded-lg bg-panel px-2.5 text-[13px] ring-1 ring-inset ring-line hover:ring-line-strong'

/** One design for every money page: totals by status, filters, then the rows. */
export default function Transactions({ view = 'all' }: { view?: keyof typeof VIEWS }) {
  const v = VIEWS[view]
  const all = view === 'all'
  const [sp, setSp] = useSearchParams()
  const get = (k: string) => sp.get(k) ?? ''
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(sp)
    if (v) next.set(k, v)
    else next.delete(k)
    if (k !== 'offset') next.delete('offset')
    setSp(next, { replace: true })
  }
  const [typed, setTyped] = useState(get('q'))
  useEffect(() => {
    const t = setTimeout(() => typed.trim() !== get('q') && set('q', typed.trim()), 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])
  const offset = Number(get('offset')) || 0
  const query = {
    types: get('type') || v.types.join(','),
    state: get('state'),
    asset: get('asset'),
    chain: get('chain'),
    q: get('q'),
    from: get('from'),
    to: get('to'),
    stuck: get('stuck'),
    sort: get('sort'),
  }
  const d = useLoad(() => api.transactions({ ...query, offset, limit: PAGE }), [sp.toString(), view])

  const exportCsv = async () => {
    try {
      const all = await api.transactions({ ...query, limit: 2000 })
      const cols: (keyof Tx)[] = ['at', 'type', 'state', 'amount', 'asset', 'from_chain', 'to_chain', 'address', 'tx_hash', 'ref', 'id', 'error']
      // A cell starting with =, +, - or @ is run as a formula by spreadsheets.
      const cell = (v: unknown) => `"${String(v ?? '').replace(/^([=+\-@])/, "'$1").replaceAll('"', '""')}"`
      const url = URL.createObjectURL(new Blob([[cols.join(','), ...all.items.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n')], { type: 'text/csv' }))
      Object.assign(document.createElement('a'), { href: url, download: `klyro-${view}.csv` }).click()
      URL.revokeObjectURL(url)
      if (all.total > all.items.length) toast.ok(`Exported the first ${all.items.length} of ${all.total}. Narrow the dates for the rest.`)
    } catch (e) {
      toast.bad((e as Error).message)
    }
  }

  const select = (key: string, label: string, options: [string, string][]) => (
    <select aria-label={label} value={get(key)} onChange={(e) => set(key, e.target.value)} className={PICK}>
      <option value="">{label}</option>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  )

  const state = get('state')
  const count = (k: string) => d.data?.totals.find((x) => x.state === k)
  const every = d.data?.totals.reduce((a, t) => a + Number(t.n ?? 0), 0)
  const usdc = state ? Number(count(state)?.usdc ?? 0) : (d.data?.totals.reduce((a, t) => a + Number(t.usdc ?? 0), 0) ?? 0)
  const filtered = ['q', 'type', 'chain', 'from', 'to', 'stuck', 'asset'].some((k) => get(k))
  /** Drops the filters; keeps the status tab unless everything should go. */
  const clear = (tabToo = false) => {
    const next = new URLSearchParams()
    if (state && !tabToo) next.set('state', state)
    setTyped('')
    setSp(next, { replace: true })
  }
  const tab = (key: string, label: string, n: number | undefined, dot?: string) => {
    const on = state === key
    return (
      <button key={key || 'all'} role="tab" aria-selected={on} onClick={() => set('state', key)} className={cx('relative flex h-11 shrink-0 items-center gap-2 px-1 text-[13px] font-medium transition-colors', on ? 'text-fg' : 'text-dim hover:text-fg')}>
        {dot && <span className={cx('size-2 rounded-full', dot)} />}
        {label}
        <span className={cx('rounded-md px-1.5 text-[11px] leading-5 font-semibold num', on ? 'bg-fg text-ink' : 'bg-raise text-dim')}>{d.data ? (n ?? 0).toLocaleString() : '–'}</span>
        {on && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-acid" />}
      </button>
    )
  }

  return (
    <>
      <PageHead title={v.title} sub={v.sub}>
        <Button onClick={exportCsv}>
          <Download className="size-4" /> Export CSV
        </Button>
      </PageHead>
      <Card>
        <div role="tablist" aria-label="Status" className="flex items-center gap-5 overflow-x-auto border-b border-line px-4">
          {tab('', 'All', every)}
          {STATES.map(([key, label]) => tab(key, label, Number(count(key)?.n ?? 0), STATE_DOT[key].split(' ')[0]))}
          <span className="ml-auto hidden shrink-0 text-[13px] text-dim sm:block num">{d.data ? `${num(String(usdc), 2)} USDC` : ''}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <label className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Hash, reference, wallet or id" aria-label="Search" className="h-9 w-full rounded-lg bg-panel pr-3 pl-9 text-[13px] ring-1 ring-inset ring-line focus:ring-line-strong focus:outline-none" />
          </label>
          {all && select('type', 'All types', Object.entries(TX_TYPE))}
          {(all || view === 'cross') && select('chain', 'Any chain', CHAINS.map((c) => [c, chainName(c)]))}
          <span className="flex h-9 items-center rounded-lg bg-panel text-[13px] text-faint ring-1 ring-inset ring-line">
            <input type="date" aria-label="From date" value={get('from')} onChange={(e) => set('from', e.target.value)} className="h-full rounded-l-lg bg-transparent px-2.5 text-fg" />
            –
            <input type="date" aria-label="To date" value={get('to')} onChange={(e) => set('to', e.target.value)} className="h-full rounded-r-lg bg-transparent px-2.5 text-fg" />
          </span>
          <button aria-pressed={!!get('stuck')} onClick={() => set('stuck', get('stuck') ? '' : '1')} className={cx('flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] ring-1 ring-inset', get('stuck') ? 'bg-warn/10 font-semibold text-warn ring-warn/30' : 'bg-panel text-dim ring-line hover:text-fg')}>
            <Clock className="size-3.5" /> Stuck over 1 hour
          </button>
          {filtered && (
            <button onClick={() => clear()} className="flex h-9 items-center gap-1 px-1.5 text-[13px] font-medium text-dim hover:text-fg">
              <X className="size-3.5" /> Clear
            </button>
          )}
          <button onClick={() => set('sort', get('sort') === 'asc' ? '' : 'asc')} className="ml-auto flex h-9 items-center gap-1.5 rounded-lg px-2 text-[13px] text-dim hover:bg-raise hover:text-fg">
            <ArrowDownUp className="size-3.5" />
            {get('sort') === 'asc' ? 'Oldest first' : 'Newest first'}
          </button>
        </div>

        {d.error ? (
          <ErrorBox error={d.error} onRetry={d.reload} />
        ) : !d.data ? (
          <SkList rows={8} avatar={false} />
        ) : d.data.items.length ? (
          <TxList items={d.data.items} changed={d.reload} head />
        ) : (
          <div className="px-4 py-14 text-center">
            <p className="font-semibold">No transactions match</p>
            <p className="mt-1 text-[13px] text-dim">{filtered || state ? 'Try a wider date range or clear the filters.' : 'Money that moves through Klyro shows up here.'}</p>
            {(filtered || state) && (
              <Button className="mt-4" onClick={() => clear(true)}>
                Clear filters
              </Button>
            )}
          </div>
        )}

        {!!d.data?.total && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[13px] text-dim">
            <span className="num">
              <b className="font-semibold text-fg">
                {offset + 1}–{offset + d.data.items.length}
              </b>{' '}
              of {d.data.total.toLocaleString()}
            </span>
            <span className="flex gap-1">
              <button aria-label="Previous page" disabled={!offset} onClick={() => set('offset', String(Math.max(0, offset - PAGE) || ''))} className="grid size-8 place-items-center rounded-lg ring-1 ring-inset ring-line hover:bg-raise disabled:opacity-40 disabled:hover:bg-transparent">
                <ChevronLeft className="size-4" />
              </button>
              <button aria-label="Next page" disabled={offset + PAGE >= d.data.total} onClick={() => set('offset', String(offset + PAGE))} className="grid size-8 place-items-center rounded-lg ring-1 ring-inset ring-line hover:bg-raise disabled:opacity-40 disabled:hover:bg-transparent">
                <ChevronRight className="size-4" />
              </button>
            </span>
          </div>
        )}
      </Card>
    </>
  )
}
