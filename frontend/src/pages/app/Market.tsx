import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ArrowLeft, RefreshCw, Search } from 'lucide-react'
import { Button, Empty, PageHead, Panel, Segmented, Skeleton, ago, cx } from '../../components/ui'
import { LineChart } from '../../components/Charts'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { marketData, type MdAsset, type MdAnswer, type MdDetails, type MdPeriod, type MdRow, type MdTrending } from '../../lib/stellar'

type Tab = 'top' | 'trending' | 'gainers' | 'losers' | 'volume' | 'klyro'
const TABS: { value: Tab; label: string }[] = [
  { value: 'top', label: 'Top' },
  { value: 'trending', label: 'Trending' },
  { value: 'gainers', label: 'Gainers' },
  { value: 'losers', label: 'Losers' },
  { value: 'volume', label: 'Volume' },
  { value: 'klyro', label: 'In Klyro' },
]
const PERIODS: { value: MdPeriod; label: string }[] = [
  { value: '24h', label: '1D' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
  { value: '90d', label: '90D' },
  { value: '1y', label: '1Y' },
  { value: 'all', label: 'All' },
]

/** A price as text: more digits for tiny prices, and "no price" (never $0) when there is none. */
export const money = (s: string | null | undefined) => {
  if (s == null) return 'No price'
  const n = Number(s)
  if (!Number.isFinite(n)) return 'No price'
  if (n >= 1) return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n >= 1000 ? 0 : 2 })
  return `$${n.toPrecision(3).replace(/\.?0+$/, '')}`.replace(/e-(\d+)/, (_m, e) => `×10⁻${e}`)
}
const compact = (s: string | null | undefined) => (s == null ? '—' : `$${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(Number(s))}`)
export function Change({ v }: { v: number | null | undefined }) {
  if (v == null) return <span className="text-dim">—</span>
  return <span className={cx('tabular-nums', v >= 0 ? 'text-ok' : 'text-bad')}>{`${v >= 0 ? '+' : ''}${v.toFixed(2)}%`}</span>
}

/** Says when the numbers are old, and that a price here is a reference, not what a swap will pay. */
function Freshness({ a }: { a: { at: string; stale: boolean; source: string } | null }) {
  if (!a) return null
  return (
    <p className={cx('text-xs', a.stale ? 'text-warn' : 'text-dim')} role={a.stale ? 'status' : undefined}>
      {a.stale ? 'CoinGecko is not answering, so these are the last prices we had, from ' : 'Prices from CoinGecko, updated '}
      {ago(new Date(a.at).getTime())}. These are reference prices; a swap shows its own quote.
    </p>
  )
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, set] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true })
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    set((s) => ({ ...s, loading: true, error: null }))
    load().then(
      (data) => live && set({ data, error: null, loading: false }),
      (e: Error) => live && set((s) => ({ data: s.data, error: e.message || 'Market data is not available right now.', loading: false })),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n])
  return { ...state, retry: useCallback(() => setN((x) => x + 1), []) }
}

function Row({ r, onOpen }: { r: MdRow | MdTrending; onOpen: () => void }) {
  const full = 'change24h' in r ? r : null
  return (
    <li>
      <button onClick={onOpen} className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-raise focus-visible:bg-raise">
        <span className="w-6 text-xs tabular-nums text-dim">{r.rank ?? ''}</span>
        {r.image ? <img src={r.image} alt="" width={28} height={28} loading="lazy" className="h-7 w-7 rounded-full" /> : <span className="h-7 w-7 rounded-full bg-raise" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{r.name}</span>
          <span className="text-xs text-dim">{r.symbol}</span>
        </span>
        <span className="text-right">
          <span className="block tabular-nums">{money(r.priceUsd)}</span>
          {full && <Change v={full.change24h} />}
        </span>
        {full && <span className="hidden w-24 text-right text-sm tabular-nums text-dim sm:block">{compact(full.marketCapUsd)}</span>}
        {full && <span className="hidden w-24 text-right text-sm tabular-nums text-dim md:block">{compact(full.volume24hUsd)}</span>}
      </button>
    </li>
  )
}

export function Detail({ id, onBack, head }: { id: string; onBack: () => void; head?: ReactNode }) {
  const [period, setPeriod] = useState<MdPeriod>('7d')
  const d = useLoad(() => marketData.coin(id), [id])
  const h = useLoad(() => marketData.history(id, period), [id, period])
  const coin: MdDetails | undefined = d.data?.data
  const points = useMemo(() => (h.data?.data.points ?? []).map((p) => ({ t: p.t, v: Number(p.p) })), [h.data])
  const perf: [string, number | null | undefined][] = coin ? [['1h', coin.performance.h1], ['24h', coin.performance.h24], ['7d', coin.performance.d7], ['30d', coin.performance.d30], ['1y', coin.performance.y1]] : []
  return (
    <div>
      <button onClick={onBack} className="mb-3 inline-flex items-center gap-1 text-sm text-dim hover:text-ink">
        <ArrowLeft size={14} /> Market
      </button>
      {d.error && !coin ? (
        <Panel>
          <Empty icon={<AlertTriangle size={18} />} title="Could not load this coin" action={<Button onClick={d.retry}>Try again</Button>}>
            {d.error}
          </Empty>
        </Panel>
      ) : !coin ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-4">
          {head}
          <div className="flex items-center gap-3">
            {coin.image && <img src={coin.image} alt="" width={40} height={40} className="h-10 w-10 rounded-full" />}
            <div>
              <h2 className="text-xl font-semibold">{coin.name} <span className="text-base font-normal text-dim">{coin.symbol}</span></h2>
              <p className="text-2xl tabular-nums">{money(coin.priceUsd)}</p>
            </div>
          </div>
          <Panel>
            <div className="mb-3"><Segmented value={period} options={PERIODS} onChange={setPeriod} /></div>
            {h.loading && !h.data ? <Skeleton className="h-44 w-full" /> : h.error && !h.data ? (
              <Empty icon={<AlertTriangle size={18} />} title="No chart right now" action={<Button onClick={h.retry}>Try again</Button>}>{h.error}</Empty>
            ) : (
              <LineChart points={points} label={`${coin.name} price`} format={(n) => money(String(n))} />
            )}
            <div className="mt-3"><Freshness a={h.data ?? d.data} /></div>
          </Panel>
          <Panel>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              {([['Rank', coin.rank ? `#${coin.rank}` : '—'], ['Market cap', compact(coin.marketCapUsd)], ['Fully diluted', compact(coin.fullyDilutedUsd)], ['24h volume', compact(coin.volume24hUsd)], ['Circulating', coin.circulatingSupply ? new Intl.NumberFormat('en-US', { notation: 'compact' }).format(Number(coin.circulatingSupply)) : '—'], ['Max supply', coin.maxSupply ? new Intl.NumberFormat('en-US', { notation: 'compact' }).format(Number(coin.maxSupply)) : 'No cap']] as const).map(([k, v]) => (
                <div key={k}><dt className="text-dim">{k}</dt><dd className="tabular-nums">{v}</dd></div>
              ))}
              {coin.ath && <div><dt className="text-dim">All-time high</dt><dd className="tabular-nums">{money(coin.ath.usd)}</dd></div>}
              {coin.atl && <div><dt className="text-dim">All-time low</dt><dd className="tabular-nums">{money(coin.atl.usd)}</dd></div>}
            </dl>
            <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm">
              {perf.map(([k, v]) => <span key={k}><span className="text-dim">{k} </span><Change v={v} /></span>)}
            </div>
          </Panel>
          {coin.description && <Panel><p className="text-sm leading-relaxed text-dim">{coin.description}</p></Panel>}
          {(coin.links.homepage || coin.links.whitepaper || coin.links.explorers.length > 0) && (
            <p className="flex flex-wrap gap-4 text-sm">
              {[coin.links.homepage && ['Website', coin.links.homepage], coin.links.whitepaper && ['Whitepaper', coin.links.whitepaper], ...coin.links.explorers.map((u, i) => ['Explorer' + (i ? ` ${i + 1}` : ''), u])].filter(Boolean).map((l) => {
                const [label, href] = l as [string, string]
                return <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{label}</a>
              })}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

const NETWORK_NAME: Record<string, string> = { ethereum: 'Ethereum', base: 'Base', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', avalanche: 'Avalanche', bnb: 'BNB Chain', monad: 'Monad', solana: 'Solana', stellar: 'Stellar', sui: 'Sui', starknet: 'Starknet', bitcoin: 'Bitcoin' }
const short = (a: string) => (a.length > 18 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a)

/** The tokens Klyro lists, each on its own network: the same ticker on two networks is two assets. */
function KlyroAssets() {
  const l = useLoad(() => marketData.assets(), [])
  if (l.loading && !l.data) return <div className="space-y-3 p-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
  if (l.error && !l.data) return <Empty icon={<AlertTriangle size={18} />} title="Could not load Klyro assets" action={<Button onClick={l.retry}>Try again</Button>}>{l.error}</Empty>
  return (
    <ul className="divide-y divide-line">
      {(l.data?.data ?? []).map((a) => (
        <li key={a.id}>
          <Link to={`/app/asset/${encodeURIComponent(a.id)}`} className="flex items-center gap-3 px-4 py-3 transition hover:bg-raise">
            <TokenLogo symbol={a.symbol} network={NETWORK_NAME[a.network]} className="size-8" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{a.symbol} <span className="font-normal text-dim">on {NETWORK_NAME[a.network] ?? a.network}</span></span>
              <span className="block truncate text-xs text-dim">{a.name}, {a.isNative ? 'the network coin' : short(a.address)}</span>
            </span>
            <span className={cx('text-xs', a.verification === 'verified' ? 'text-ok' : 'text-warn')}>{a.verification === 'verified' ? 'Verified' : 'Not verified'}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** One Klyro asset by network and address: what it is, where it lives, and its market data if CoinGecko has it. */
export function AssetPage() {
  const { assetId = '' } = useParams()
  const nav = useNavigate()
  const a = useLoad(() => marketData.asset(assetId), [assetId])
  const asset: MdAsset | undefined = a.data?.asset
  if (a.error && !asset)
    return (
      <Panel>
        <Empty icon={<AlertTriangle size={18} />} title="No market data for this asset" action={<Button onClick={() => nav('/app/market')}>Back to Market</Button>}>
          {a.error}
        </Empty>
      </Panel>
    )
  if (!asset || !asset.coingeckoId) return <Skeleton className="h-64 w-full" />
  return (
    <Detail
      id={asset.coingeckoId}
      onBack={() => nav('/app/market')}
      head={
        <Panel>
          <div className="flex items-center gap-3">
            <NetworkLogo network={NETWORK_NAME[asset.network] ?? asset.network} className="size-8" />
            <div className="min-w-0 text-sm">
              <p className="font-medium">{asset.symbol} on {NETWORK_NAME[asset.network] ?? asset.network}</p>
              <p className="truncate text-dim">{asset.isNative ? 'The network coin' : asset.address}</p>
              <p className="text-dim">{asset.decimals} decimals{asset.issuer ? `, issued by ${asset.issuer}` : ''}, {asset.verification === 'verified' ? 'verified by Klyro' : 'not verified'}</p>
            </div>
          </div>
        </Panel>
      }
    />
  )
}

/** Live prices, movers and charts from CoinGecko. The server holds the key; this page only reads. */
export default function Market() {
  const [tab, setTab] = useState<Tab>('top')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const list = useLoad<MdAnswer<(MdRow | MdTrending)[]>>(
    () => (tab === 'klyro' ? Promise.resolve({ data: [], source: '', at: new Date().toISOString(), stale: false }) : tab === 'top' ? marketData.listings(1) : tab === 'volume' ? marketData.listings(1, 'volume_desc') : tab === 'trending' ? marketData.trending() : marketData.movers(tab)),
    [tab],
  )
  const rows = useMemo(() => {
    const all = list.data?.data ?? []
    const s = q.trim().toLowerCase()
    return s ? all.filter((r) => r.name.toLowerCase().includes(s) || r.symbol.toLowerCase().includes(s)) : all
  }, [list.data, q])

  if (open) return <Detail id={open} onBack={() => setOpen(null)} />
  return (
    <div>
      <PageHead title="Market" actions={<Button variant="ghost" onClick={list.retry} aria-label="Refresh"><RefreshCw size={14} className={list.loading ? 'animate-pulse' : ''} /></Button>} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented value={tab} options={TABS} onChange={setTab} />
        <label className="relative block sm:w-64">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter this list" aria-label="Filter this list" className="w-full rounded-full bg-raise py-2 pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ink/30" />
        </label>
      </div>
      {tab !== 'klyro' && <div className="mb-2"><Freshness a={list.data} /></div>}
      <Panel>
        {tab === 'klyro' ? <KlyroAssets /> : list.loading && !list.data ? (
          <div className="space-y-3 p-2">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : list.error && !list.data ? (
          <Empty icon={<AlertTriangle size={18} />} title="Market data is not available" action={<Button onClick={list.retry}>Try again</Button>}>
            {list.error}
          </Empty>
        ) : rows.length === 0 ? (
          <Empty icon={<Search size={18} />} title={q ? 'Nothing matches' : 'Nothing to show yet'}>{q ? 'Try another name or symbol.' : 'Check back in a moment.'}</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((r) => <Row key={r.coinId} r={r} onOpen={() => setOpen(r.coinId)} />)}
          </ul>
        )}
      </Panel>
    </div>
  )
}
