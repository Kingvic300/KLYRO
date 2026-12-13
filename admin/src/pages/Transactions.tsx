import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Download, Search } from 'lucide-react'
import { api, type Tx } from '../lib/api'
import { CHAINS, TX_TYPE, chainName, num } from '../lib/format'
import { TxList } from '../components/TxList'
import { TONE } from '../lib/colors'
import { STATE_TONE } from '../components/TxDrawer'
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
const PICK = 'h-9 rounded-lg border border-line-strong bg-panel px-2.5 text-[13px]'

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

  return (
    <>
      <PageHead title={v.title} sub={v.sub}>
        <Button onClick={exportCsv}>
          <Download className="size-4" /> Export CSV
        </Button>
      </PageHead>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {STATES.map(([key, label]) => {
          const t = d.data?.totals.find((x) => x.state === key)
          const on = get('state') === key
          return (
            <button key={key} aria-pressed={on} onClick={() => set('state', on ? '' : key)} className={cx('rounded-xl border p-4 text-left', TONE[({ settled: 'green', pending: 'amber', failed: 'red', refunded: 'blue' } as const)[key]], on && 'ring-2 ring-current')}>
              <span className={cx('flex items-center gap-1.5 text-[13px]', STATE_TONE[key])}>
                <span className="size-1.5 rounded-full bg-current" />
                {label}
              </span>
              <span className="mt-2 block font-display text-2xl font-semibold text-fg num">{d.data ? (t?.n ?? 0).toLocaleString() : '—'}</span>
              <span className="block text-xs text-dim num">{num(t?.usdc ?? '0', 2)} USDC</span>
            </button>
          )
        })}
      </div>
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <label className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Hash, reference, wallet or id" aria-label="Search" className="h-9 w-full rounded-lg border border-line-strong bg-panel pr-3 pl-9 text-[13px]" />
          </label>
          {all && select('type', 'All types', Object.entries(TX_TYPE))}
          {(all || view === 'cross') && select('chain', 'Any chain', CHAINS.map((c) => [c, chainName(c)]))}
          <input type="date" aria-label="From date" value={get('from')} onChange={(e) => set('from', e.target.value)} className={PICK} />
          <input type="date" aria-label="To date" value={get('to')} onChange={(e) => set('to', e.target.value)} className={PICK} />
          <label className="flex items-center gap-1.5 text-[13px]">
            <input type="checkbox" checked={!!get('stuck')} onChange={(e) => set('stuck', e.target.checked ? '1' : '')} /> Stuck over 1 hour
          </label>
          <button onClick={() => set('sort', get('sort') === 'asc' ? '' : 'asc')} className="ml-auto text-[13px] text-dim hover:text-fg">
            {get('sort') === 'asc' ? 'Oldest first' : 'Newest first'}
          </button>
        </div>
        {d.error ? <ErrorBox error={d.error} onRetry={d.reload} /> : !d.data ? <SkList rows={8} avatar={false} /> : <TxList items={d.data.items} changed={d.reload} />}
        {!!d.data?.total && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[13px] text-dim">
            <span className="num">
              {offset + 1}–{offset + d.data.items.length} of {d.data.total.toLocaleString()}
            </span>
            <span className="flex gap-2">
              <Button disabled={!offset} onClick={() => set('offset', String(Math.max(0, offset - PAGE) || ''))}>
                Previous
              </Button>
              <Button disabled={offset + PAGE >= d.data.total} onClick={() => set('offset', String(offset + PAGE))}>
                Next
              </Button>
            </span>
          </div>
        )}
      </Card>
    </>
  )
}
