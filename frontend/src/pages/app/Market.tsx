import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDownRight, ArrowLeft, ArrowUpRight, Flame, RefreshCw, Search } from 'lucide-react'
import gsap from 'gsap'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Button, Empty, PageHead, Panel, Segmented, Skeleton, ago, cx } from '../../components/ui'
import { LineChart } from '../../components/Charts'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { CoinGeckoNote } from '../../components/CoinGeckoNote'
import { CoinNotes, CompareCoins, DcaCalculator, MarketMood, PriceTarget } from '../../components/MarketTools'
import { marketData, type MdAsset, type MdAnswer, type MdDetails, type MdPeriod, type MdRow, type MdTrending } from '../../lib/stellar'

type Tab = 'top' | 'volume' | 'gainers' | 'losers' | 'trending' | 'klyro'
const TABS: { value: Tab; label: string }[] = [
  { value: 'top', label: 'Market cap' },
  { value: 'volume', label: 'Volume' },
  { value: 'gainers', label: 'Gainers' },
  { value: 'losers', label: 'Losers' },
  { value: 'trending', label: 'Trending' },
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

/** A price as text: more digits for tiny prices, and "No price" (never $0) when there is none. */
export const money = (s: string | null | undefined) => {
  if (s == null) return 'No price'
  const n = Number(s)
  if (!Number.isFinite(n)) return 'No price'
  if (n >= 1) return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n >= 1000 ? 0 : 2 })
  return `$${n.toPrecision(3).replace(/\.?0+$/, '')}`.replace(/e-(\d+)/, (_m, e) => `×10⁻${e}`)
}
const compact = (s: string | null | undefined) => (s == null ? '—' : `$${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(Number(s))}`)
const count = (s: string | null | undefined, empty = '—') => (s == null ? empty : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(Number(s)))

export function Change({ v, arrow }: { v: number | null | undefined; arrow?: boolean }) {
  if (v == null) return <span className="text-dim">—</span>
  const up = v >= 0
  return (
    <span className={cx('inline-flex items-center gap-0.5 tabular-nums', up ? 'text-ok' : 'text-bad')}>
      {arrow && (up ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />)}
      {`${up ? '+' : ''}${v.toFixed(2)}%`}
    </span>
  )
}

/** Says when numbers are old, and that a price here is a reference, never what a swap will pay. */
function Freshness({ a }: { a: { at: string; stale: boolean } | null }) {
  if (!a) return null
  return (
    <p className={cx('text-xs', a.stale ? 'text-warn' : 'text-dim')} role={a.stale ? 'status' : undefined}>
      {a.stale ? 'CoinGecko is not answering, so these are the last prices we had, from ' : 'Prices from CoinGecko, updated '}
      {ago(new Date(a.at).getTime())}. Reference prices only: a swap shows its own quote.
    </p>
  )
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[], every = 0) {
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
  // Quiet refresh while the page is open and visible: the numbers move, the page does not jump.
  useEffect(() => {
    if (!every) return
    const t = setInterval(() => document.visibilityState === 'visible' && setN((x) => x + 1), every)
    return () => clearInterval(t)
  }, [every])
  return { ...state, retry: useCallback(() => setN((x) => x + 1), []) }
}

/** A price that blinks green or red when it moves, so a live page shows that it is live. */
function Price({ value, className }: { value: string | null; className?: string }) {
  const el = useRef<HTMLSpanElement>(null)
  const prev = useRef<string | null>(value)
  useEffect(() => {
    if (prev.current !== null && value !== null && prev.current !== value && el.current && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const up = Number(value) > Number(prev.current)
      gsap.fromTo(el.current, { backgroundColor: up ? 'rgba(34,197,94,.35)' : 'rgba(239,68,68,.35)' }, { backgroundColor: 'rgba(0,0,0,0)', duration: 1.2, ease: 'power2.out', clearProps: 'backgroundColor' })
    }
    prev.current = value
  }, [value])
  return <span ref={el} className={cx('rounded px-1 tabular-nums', className)}>{money(value)}</span>
}

/** Where the price sits between today's low and high. */
function Range({ low, high, now }: { low: string | null; high: string | null; now: string | null }) {
  const [l, h, n] = [low, high, now].map(Number)
  if (low == null || high == null || now == null || !(h! > l!)) return <span className="text-dim">—</span>
  const at = Math.min(1, Math.max(0, (n! - l!) / (h! - l!)))
  return (
    <span className="block w-full" title={`Today: ${money(low)} to ${money(high)}`}>
      <span className="relative block h-1 rounded-full bg-raise">
        <span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-fg ring-2 ring-ink" style={{ left: `${at * 100}%` }} />
      </span>
    </span>
  )
}

function Coin({ r, size = 'size-8' }: { r: { image: string | null; name: string; symbol: string }; size?: string }) {
  return r.image ? <img src={r.image} alt="" loading="lazy" className={cx(size, 'shrink-0 rounded-full')} /> : <span className={cx(size, 'shrink-0 rounded-full bg-raise')} />
}

/** The three biggest coins, large, as the first thing on the page. */
function Headline({ rows, onOpen }: { rows: MdRow[]; onOpen: (id: string) => void }) {
  return (
    <div className="-mx-5 flex snap-x snap-mandatory gap-3 overflow-x-auto px-5 pb-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:px-0">
      {rows.slice(0, 3).map((r) => (
        <button key={r.coinId} onClick={() => onOpen(r.coinId)} className="group min-w-[80%] snap-start rounded-card bg-raise p-4 text-left sm:min-w-0 transition hover:-translate-y-0.5 hover:bg-raise/70 focus-visible:ring-2 focus-visible:ring-fg/30">
          <span className="flex items-center gap-2.5">
            <Coin r={r} />
            <span className="font-medium">{r.name}</span>
            <span className="text-xs text-dim">{r.symbol}</span>
            <span className="ml-auto"><Change v={r.change24h} arrow /></span>
          </span>
          <span className="mt-3 block font-display text-3xl font-semibold tracking-tight"><Price value={r.priceUsd} /></span>
          <span className="mt-3 block"><Range low={r.low24hUsd} high={r.high24hUsd} now={r.priceUsd} /></span>
          <span className="mt-1.5 flex justify-between text-[11px] text-dim"><span>{money(r.low24hUsd)}</span><span>24h range</span><span>{money(r.high24hUsd)}</span></span>
        </button>
      ))}
    </div>
  )
}

function Table({ rows, onOpen, trending }: { rows: (MdRow | MdTrending)[]; onOpen: (id: string) => void; trending: boolean }) {
  return (
    <div role="table" aria-label="Coins">
      <div role="row" className="sticky top-0 z-10 hidden grid-cols-[2rem_minmax(0,1.6fr)_1fr_5rem_5rem_5rem_6rem_6rem_7rem] items-center gap-3 border-b border-line bg-ink/90 px-4 py-2 text-xs text-dim backdrop-blur lg:grid">
        <span role="columnheader">#</span><span role="columnheader">Coin</span><span role="columnheader" className="text-right">Price</span>
        <span role="columnheader" className="text-right">1h</span><span role="columnheader" className="text-right">24h</span><span role="columnheader" className="text-right">7d</span>
        <span role="columnheader" className="text-right">Volume</span><span role="columnheader" className="text-right">Market cap</span><span role="columnheader">Today's range</span>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r) => {
          const f = 'change24h' in r ? r : null
          return (
            <li key={r.coinId} role="row">
              <button onClick={() => onOpen(r.coinId)} className="grid w-full grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left transition hover:bg-raise focus-visible:bg-raise lg:grid-cols-[2rem_minmax(0,1.6fr)_1fr_5rem_5rem_5rem_6rem_6rem_7rem]">
                <span className="text-xs tabular-nums text-dim">{r.rank ?? ''}</span>
                <span className="flex min-w-0 items-center gap-3">
                  <Coin r={r} />
                  <span className="min-w-0"><span className="block truncate font-medium">{r.name}</span><span className="text-xs text-dim">{r.symbol}</span></span>
                </span>
                <span className="min-w-0 text-right"><Price value={r.priceUsd} className="block whitespace-nowrap" />{f && <span className="text-xs lg:hidden"><Change v={f.change24h} /></span>}</span>
                {f ? (
                  <>
                    <span className="hidden text-right text-sm lg:block"><Change v={f.change1h} /></span>
                    <span className="hidden text-right text-sm lg:block"><Change v={f.change24h} /></span>
                    <span className="hidden text-right text-sm lg:block"><Change v={f.change7d} /></span>
                    <span className="hidden text-right text-sm tabular-nums text-dim lg:block">{compact(f.volume24hUsd)}</span>
                    <span className="hidden text-right text-sm tabular-nums text-dim lg:block">{compact(f.marketCapUsd)}</span>
                    <span className="hidden lg:block"><Range low={f.low24hUsd} high={f.high24hUsd} now={f.priceUsd} /></span>
                  </>
                ) : (
                  trending && <span className="hidden text-right text-xs text-dim lg:col-span-6 lg:block">Trending on CoinGecko right now</span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Side rail: what people are looking at, and the day's biggest moves. */
function Rail({ trending, gainers, losers, onOpen }: { trending?: MdTrending[]; gainers?: MdRow[]; losers?: MdRow[]; onOpen: (id: string) => void }) {
  const list = (title: string, icon: ReactNode, rows: (MdRow | MdTrending)[] | undefined) => (
    <Panel>
      <h3 className="mb-2 flex items-center gap-1.5 px-1 text-sm font-medium">{icon}{title}</h3>
      {!rows ? <Skeleton className="h-24 w-full" /> : rows.length === 0 ? <p className="px-1 text-sm text-dim">Nothing right now. This list refreshes every few minutes.</p> : (
        <ul>
          {rows.slice(0, 5).map((r) => (
            <li key={r.coinId}>
              <button onClick={() => onOpen(r.coinId)} className="flex w-full items-center gap-2.5 rounded-xl px-1 py-1.5 text-left hover:bg-raise">
                <Coin r={r} size="size-6" />
                <span className="min-w-0 flex-1 truncate text-sm">{r.name}</span>
                {'change24h' in r ? <Change v={r.change24h} /> : <span className="text-sm tabular-nums text-dim">{money(r.priceUsd)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
  return (
    <aside className="space-y-3">
      {list('Trending', <Flame size={14} className="text-warn" />, trending)}
      {list('Biggest gainers', <ArrowUpRight size={14} className="text-ok" />, gainers)}
      {list('Biggest losers', <ArrowDownRight size={14} className="text-bad" />, losers)}
    </aside>
  )
}

export function Detail({ id, onBack, head }: { id: string; onBack: () => void; head?: ReactNode }) {
  const [period, setPeriod] = useState<MdPeriod>('7d')
  const d = useLoad(() => marketData.coin(id), [id], 30_000)
  const h = useLoad(() => marketData.history(id, period), [id, period])
  const coin: MdDetails | undefined = d.data?.data
  const points = useMemo(() => (h.data?.data.points ?? []).map((p) => ({ t: p.t, v: Number(p.p) })), [h.data])
  const move = points.length > 1 && points[0]!.v > 0 ? ((points[points.length - 1]!.v - points[0]!.v) / points[0]!.v) * 100 : null
  const perf: [string, number | null | undefined][] = coin ? [['1h', coin.performance.h1], ['24h', coin.performance.h24], ['7d', coin.performance.d7], ['30d', coin.performance.d30], ['1y', coin.performance.y1]] : []
  const stat = (k: string, v: string) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-dim">{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>
  return (
    <div>
      <button onClick={onBack} className="mb-4 inline-flex items-center gap-1 text-sm text-dim hover:text-fg"><ArrowLeft size={14} /> Market</button>
      {d.error && !coin ? (
        <Panel><Empty icon={<AlertTriangle size={18} />} title="Could not load this coin" action={<Button onClick={d.retry}>Try again</Button>}>{d.error}</Empty></Panel>
      ) : !coin ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0 space-y-4">
            {head}
            <Panel>
              <div className="p-5 sm:p-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="flex items-center gap-3">
                  {coin.image && <img src={coin.image} alt="" className="size-11 rounded-full" />}
                  <div>
                    <h2 className="text-lg font-semibold leading-tight">{coin.name} <span className="font-normal text-dim">{coin.symbol}</span></h2>
                    <p className="font-display text-3xl font-semibold tracking-tight sm:text-4xl"><Price value={coin.priceUsd} /></p>
                  </div>
                </div>
                <div className="text-right text-sm"><Change v={move} arrow /><p className="text-xs text-dim">over {PERIODS.find((p) => p.value === period)?.label}</p></div>
              </div>
              <div className="my-4 overflow-x-auto [scrollbar-width:none]"><Segmented value={period} options={PERIODS} onChange={setPeriod} /></div>
              {h.loading && !h.data ? <Skeleton className="h-56 w-full" /> : h.error && !h.data ? (
                <Empty icon={<AlertTriangle size={18} />} title="No chart right now" action={<Button onClick={h.retry}>Try again</Button>}>{h.error}</Empty>
              ) : (
                <LineChart points={points} height={220} label={`${coin.name} price`} format={(n) => money(String(n))} />
              )}
              <div className="mt-3"><Freshness a={h.data ?? d.data} /></div>
              </div>
            </Panel>
            {coin.description && <About name={coin.name} text={coin.description} />}
            {/* The tools sit under the chart, two by two, so both columns end at about the same height. */}
            <div className="grid items-start gap-4 lg:grid-cols-2">
              <PriceTarget id={id} price={coin.priceUsd ? Number(coin.priceUsd) : null} />
              <DcaCalculator id={id} symbol={coin.symbol} />
              <CompareCoins id={id} name={coin.name} />
              <CoinNotes id={id} />
            </div>
          </div>
          <div className="space-y-4">
            <Panel label="Performance">
              <div className="flex flex-wrap gap-2 p-5">{perf.map(([k, v]) => <span key={k} className="rounded-full bg-raise px-3 py-1 text-sm"><span className="text-dim">{k} </span><Change v={v} /></span>)}</div>
            </Panel>
            <Panel label="Numbers">
              <dl className="divide-y divide-line px-5 text-sm">
                {stat('Rank', coin.rank ? `#${coin.rank}` : '—')}
                {stat('Market cap', compact(coin.marketCapUsd))}
                {stat('Fully diluted', compact(coin.fullyDilutedUsd))}
                {stat('24h volume', compact(coin.volume24hUsd))}
                {stat('Circulating', count(coin.circulatingSupply))}
                {stat('Max supply', count(coin.maxSupply, 'No cap'))}
                {coin.ath && stat('All-time high', money(coin.ath.usd))}
                {coin.atl && stat('All-time low', money(coin.atl.usd))}
              </dl>
            </Panel>
            {(coin.links.homepage || coin.links.whitepaper || coin.links.explorers.length > 0) && (
              <p className="flex flex-wrap gap-x-4 gap-y-2 px-2 text-sm">
                {([coin.links.homepage && ['Website', coin.links.homepage], coin.links.whitepaper && ['Whitepaper', coin.links.whitepaper], ...coin.links.explorers.map((u, i) => ['Explorer' + (i ? ` ${i + 1}` : ''), u])].filter(Boolean) as [string, string][]).map(([label, href]) => (
                  <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{label}</a>
                ))}
              </p>
            )}
          </div>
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
          <div className="flex items-center gap-3 p-5">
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
  // `?coin=<CoinGecko id>` opens that coin's chart (a token tapped on Home); Back returns to the list.
  const [params, setParams] = useSearchParams()
  const open = params.get('coin')
  const setOpen = (id: string | null) => setParams(id ? { coin: id } : {}, { replace: !id })
  const top = useLoad(() => marketData.listings(1), [], 30_000)
  const rail = useLoad(() => Promise.allSettled([marketData.trending(), marketData.movers('gainers'), marketData.movers('losers')]), [], 120_000)
  const list = useLoad<MdAnswer<(MdRow | MdTrending)[]>>(
    () => (tab === 'top' ? marketData.listings(1) : tab === 'volume' ? marketData.listings(1, 'volume_desc') : tab === 'trending' ? marketData.trending() : tab === 'klyro' ? Promise.resolve({ data: [], source: '', at: new Date().toISOString(), stale: false }) : marketData.movers(tab)),
    [tab],
    tab === 'top' || tab === 'volume' ? 30_000 : 0,
  )
  const rows = useMemo(() => {
    const all = list.data?.data ?? []
    const s = q.trim().toLowerCase()
    return s ? all.filter((r) => r.name.toLowerCase().includes(s) || r.symbol.toLowerCase().includes(s)) : all
  }, [list.data, q])
  const ok = <T,>(r: PromiseSettledResult<MdAnswer<T>> | undefined): T | never[] | undefined => (r?.status === 'fulfilled' ? r.value.data : r ? [] : undefined)
  const [tr, ga, lo] = rail.data ?? []

  if (open) return <Detail id={open} onBack={() => setOpen(null)} />
  return (
    <div>
      <PageHead title="Market" actions={<Button variant="ghost" onClick={() => (top.retry(), list.retry())} aria-label="Refresh"><RefreshCw size={14} className={list.loading ? 'animate-spin' : ''} /></Button>} />
      {top.data && <MarketMood rows={top.data.data as MdRow[]} />}
      <div className="mb-5">{top.data ? <Headline rows={top.data.data as MdRow[]} onOpen={setOpen} /> : top.error ? null : <div className="-mx-5 flex gap-3 overflow-hidden px-5 sm:mx-0 sm:grid sm:grid-cols-3 sm:px-0">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-36 min-w-[80%] rounded-card sm:min-w-0" />)}</div>}</div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="min-w-0">
          <div className="mb-3 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="-mx-5 overflow-x-auto px-5 [scrollbar-width:none] lg:mx-0 lg:px-0"><div className="w-max"><Segmented value={tab} options={TABS} onChange={setTab} /></div></div>
            <label className="relative block lg:w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter this list" aria-label="Filter this list" className="w-full rounded-full bg-raise py-2 pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-fg/30" />
            </label>
          </div>
          {tab !== 'klyro' && <div className="mb-2"><Freshness a={list.data} /></div>}
          <Panel className="!p-0">
            {tab === 'klyro' ? <KlyroAssets /> : list.loading && !list.data ? (
              <div className="space-y-3 p-4">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            ) : list.error && !list.data ? (
              <Empty icon={<AlertTriangle size={18} />} title="Market data is not available" action={<Button onClick={list.retry}>Try again</Button>}>{list.error}</Empty>
            ) : rows.length === 0 ? (
              <Empty icon={<Search size={18} />} title={q ? 'Nothing matches' : 'Nothing to show yet'}>{q ? 'Try another name or symbol.' : 'Check back in a moment.'}</Empty>
            ) : (
              <Table rows={rows} onOpen={setOpen} trending={tab === 'trending'} />
            )}
          </Panel>
        </section>
        <Rail trending={ok<MdTrending[]>(tr as never) as MdTrending[] | undefined} gainers={ok<MdRow[]>(ga as never) as MdRow[] | undefined} losers={ok<MdRow[]>(lo as never) as MdRow[] | undefined} onOpen={setOpen} />
      </div>
      <CoinGeckoNote className="mt-4" what="Prices, charts, movers and market caps." />
    </div>
  )
}

/** A coin's description: a few lines, the rest one tap away. */
function About({ name, text }: { name: string; text: string }) {
  const [all, setAll] = useState(false)
  const long = text.length > 320
  return (
    <Panel label={`About ${name}`}>
      <div className="p-5">
        <p className={cx('max-w-[70ch] text-sm leading-relaxed text-dim', long && !all && 'line-clamp-4')}>{text}</p>
        {long && (
          <button type="button" onClick={() => setAll((a) => !a)} className="mt-2 text-sm font-medium text-acid-ink">
            {all ? 'Show less' : 'Read more'}
          </button>
        )}
      </div>
    </Panel>
  )
}
