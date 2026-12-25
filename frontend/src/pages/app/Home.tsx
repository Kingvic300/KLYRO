import { useWithGno } from '../../lib/gnoLite'
import { useCallback, useEffect, useRef, useState } from 'react'
import { TokenLogo, NetworkLogo } from '../../components/TokenLogo'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { COINGECKO, market } from '../../lib/stellar'
import { PendingOrders } from '../../components/PendingOrders'
import { RateCard } from '../../components/RateTools'
import { TopMovers } from '../../components/MarketTools'
import { CustomizeHome, Greeting, LastUpdated, RecentlyUsed, SHORTCUTS, setHomePrefs, useHomePrefs } from '../../components/HomeExtras'
import { motion } from 'motion/react'
import { ArrowRight, ChevronDown, Star, X } from 'lucide-react'
import { AsksForYou, BillReminders, BirthdayCard, InsightsCard, InstallCard, MonthSummary } from '../../components/HomeCards'
import { BalanceEye, Money } from '../../components/Privacy'
import { Amount, PullToRefresh, haptic } from '../../components/Pro'
import { SetupChecklist } from '../../components/SetupChecklist'
import { Tour } from '../../components/Tour'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { useWalletBalances } from '../../components/StarknetState'
import { UsernameRenewal } from '../../components/Username'
import { Panel, Skeleton, SkeletonLines, cx, rise } from '../../components/ui'
import { useStore } from '../../lib/store'
import { useUsdcNetworks } from '../../components/UsdcNetworks'
import { useWorth, type Worth } from '../../lib/worth'
import { useMySolana, useWithSolana } from '../../lib/solanaWallet'
import { ngn as ngnFmt, usd } from '../../lib/format'
import { HistoryButton, HistoryEmpty, HistoryRows, useHistory, type Row } from './StellarActivity'
import { Sparkline } from '../../components/Charts'
import { WrappedBanner } from '../../components/WrappedStory'

/** Home: the balance and what to do with it, what needs you, then recent payments. */
export default function Home() {
  const [params] = useSearchParams()
  // Old links (/app?history=in) open the history page.
  const h = params.get('history')
  if (h !== null) return <Navigate to={`/app/history${h === 'in' || h === 'out' ? `?filter=${h}` : ''}`} replace />
  return (
    <StellarGate>
      <Inner />
    </StellarGate>
  )
}


const TOUR = [
  { target: 'balance', title: 'This is your balance', body: 'Shown in naira, with your dollars and tokens underneath. It counts up when money arrives.' },
  { target: 'pay', title: 'Pay anyone', body: 'Send to a Klyro ID, a phone number, a saved contact, or scan their code.' },
  { target: 'hide', title: 'Hide your balance', body: 'Tap the eye when someone is looking over your shoulder. Tap again to show it.' },
]

function Inner() {
  const { state } = useStellarState()
  // One wallet: Stellar and Starknet balances together.
  const { balances: held, reload } = useWalletBalances()
  const balances = useWithGno(useWithSolana(held))
  const history = useHistory()
  const refresh = useCallback(async () => {
    await Promise.all([Promise.resolve(reload()), history.tl.reload()])
  }, [reload, history.tl])
  const prefs = useHomePrefs()
  const simple = prefs.layout === 'simple'
  // When the balance last changed hands from the server, for "Updated 2 min ago".
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)
  // Keyed on the amounts, not the object, so a re-render alone never counts as an update.
  const balancesKey = balances ? JSON.stringify(balances) : ''
  useEffect(() => {
    if (balancesKey) setUpdatedAt(Date.now())
  }, [balancesKey])
  const fit = useRowsThatFit()
  // The latest payments, `n` of them, with sign-in, loading and empty states. `link`: the way to the rest, under them.
  const recent = (n: number, link = true) =>
    history.tl.needsSignIn ? (
      <button onClick={history.tl.signIn} className="w-full py-6 text-sm text-dim underline underline-offset-2">
        Confirm it's you to see your payments
      </button>
    ) : !history.tl.data ? (
      <SkeletonLines lines={Math.max(1, n - 1)} className="py-4" />
    ) : history.rows.length === 0 ? (
      <HistoryEmpty />
    ) : (
      <>
        <HistoryRows rows={history.rows.slice(0, n)} actions={false} />
        {link && history.rows.length > n && (
          <Link to="/app/history" className="mt-1 flex items-center justify-center gap-1 rounded-2xl py-2.5 text-sm font-medium text-dim hover:bg-raise hover:text-fg">
            See all {history.rows.length} <ArrowRight className="size-4" />
          </Link>
        )}
      </>
    )
  return (
    <PullToRefresh onRefresh={refresh}>
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        <WrappedBanner />
        <BalanceCard balances={state ? balances : undefined} feesOwed={state?.feesOwed} rows={history.tl.data ? history.rows : null} simple={simple} updatedAt={updatedAt} recent={recent(fit.rows, false)} column={fit.column} />
        <AsksForYou />
        {!simple && (
          <>
            <BillReminders />
            <BirthdayCard />
            <InsightsCard />
            <InstallCard />
            <UsernameRenewal />
            <SetupChecklist />
          </>
        )}
        {/* Phones and tablets: Recent under everything. Desktop shows it inside the balance card instead. */}
        <Panel className="lg:col-span-3 lg:hidden" label="Recent" aside={<HistoryButton className="h-7 border-0 px-2 text-xs" />}>
          <div className="px-3 pb-3 sm:px-4">{recent(6)}</div>
        </Panel>
      </motion.div>
      <Tour ready={!!state} steps={TOUR} />
    </PullToRefresh>
  )
}

const MOST_ROWS = 4
/** The tallest a payment and its day heading get; a row comes back only when there is this much room, so it can't flicker. */
const ROW = 90

/**
 * Desktop: how many recent payments fit under the balance without the page scrolling, from 1 to 4. `column` goes on the
 * content above and including them. On a screen too short even for one, the page scrolls as usual.
 */
function useRowsThatFit() {
  const [rows, setRows] = useState(MOST_ROWS)
  const column = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = column.current
    const card = el?.closest('section')
    const main = el?.closest('main')
    if (!el || !card || !main) return
    const measure = () => {
      const under = parseFloat(getComputedStyle(card).paddingBottom) + parseFloat(getComputedStyle(main).paddingBottom)
      const room = window.innerHeight - (el.getBoundingClientRect().bottom + window.scrollY + under)
      setRows((n) => (room < 0 ? Math.max(1, n - 1) : room > ROW ? Math.min(MOST_ROWS, n + 1) : n))
    }
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      seen.disconnect()
      window.removeEventListener('resize', measure)
    }
    // Measured again after every change, until it settles.
  }, [rows])
  return { rows, column }
}

/** The balance in naira, kobo smaller, and the four things people do most. */
function BalanceCard({ balances, feesOwed, rows, simple, updatedAt, recent, column }: { balances?: Record<string, string>; feesOwed?: string; rows: Row[] | null; simple: boolean; updatedAt: number | null; recent: React.ReactNode; column: React.Ref<HTMLDivElement> }) {
  const w = useWorth(balances)
  const shortcuts = useHomePrefs().shortcuts.filter((to) => SHORTCUTS[to])
  const name = useStore((s) => s.account?.passkey.label)
  const hidden = useStore((s) => s.hideBalance)
  // Every other coin held, on any chain, largest in value first (dollars lead the line).
  // If a price is missing, show what is priced rather than nothing.
  const ngn = w.ngn ?? (w.rate ? w.rows.reduce((n, r) => n + (r.usd ?? 0), 0) * w.rate : null)
  return (
    <motion.section variants={rise} className={cx(useHomePrefs().card !== 'theme' && 'theme-dark', 'relative overflow-hidden rounded-hero bg-panel p-5 text-fg shadow-[var(--k-shadow)] sm:p-7 lg:col-span-3')}>
      <div aria-hidden className="pointer-events-none absolute -top-24 -right-20 size-72 rounded-full bg-acid/10 blur-3xl" />
      {/* Balance, actions, rate and movers on the left; the month and tokens beside them on wide screens, under them on phones. */}
      <div className="relative grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-8">
      <div className="min-w-0">
      <div ref={column}>
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Greeting name={name} />
          <p className="mt-1 flex items-center gap-2 text-sm text-dim">
            {name ? `${name}'s balance` : 'Balance'}
            <span data-tour="hide" className="inline-flex rounded-full">
              <BalanceEye className="size-7" />
            </span>
          </p>
          <p className="sr-only" aria-live="polite" aria-atomic>
            {balances && !hidden && ngn !== null ? `Balance ${ngnFmt(ngn)}` : ''}
          </p>
          <div className="mt-2" data-tour="balance" aria-hidden={!!balances && !hidden && ngn !== null}>
            {balances ? (
              <Money dots={<span className="font-display text-5xl font-semibold sm:text-6xl">₦••••••</span>}>
                <Amount ngn={ngn} size="xl" align="left" rolling sub={w.usd !== null ? `${usd(w.usd)} in dollars` : undefined} />
              </Money>
            ) : (
              <Skeleton className="h-14 w-64" />
            )}
          </div>
        </div>
        <span className="flex shrink-0 items-center gap-1.5">
          <CustomizeHome compact />
          <HistoryButton className="shrink-0 border-line bg-raise/60" />
        </span>
      </div>
      <Trend now={ngn} rows={rows} worth={w} />
      {Number(feesOwed ?? 0) > 0 && <p className="relative mt-3 text-xs text-dim">{feesOwed} USDC in fees will be added to your next payment.</p>}
      <div className="relative mt-6 grid grid-cols-4 gap-2 sm:max-w-md sm:gap-4">
        {shortcuts.map((to, i) => {
          const a = SHORTCUTS[to]
          const primary = i === 0
          return (
            <Link key={to} to={to} onClick={() => haptic()} data-tour={to === '/app/pay' ? 'pay' : undefined} className="group flex flex-col items-center gap-2 text-xs font-medium sm:text-sm">
              <span className={cx('grid size-13 place-items-center rounded-full transition-transform group-hover:-translate-y-0.5 group-active:scale-95 sm:size-14', primary ? 'bg-acid text-on-acid shadow-[0_10px_24px_-10px] shadow-acid/60' : 'bg-raise text-fg')}>
                <a.icon className="size-5" strokeWidth={2} />
              </span>
              {a.label}
            </Link>
          )
        })}
      </div>
      {/* Phones only: the sidebar covers recent pages on desktop, and pull to refresh is a touch gesture. */}
      <div className="relative mt-5 space-y-2 lg:hidden">
        <RecentlyUsed />
        <LastUpdated at={updatedAt} />
      </div>
      {/* The rate and movers fill the space under the actions, so the two columns end together. */}
      <div className="relative mt-5 space-y-5">
        <PendingOrders />
        {!simple && <RateCard />}
        {!simple && <TopMovers />}
        {/* Desktop: the latest payments fill the space under the actions. */}
        <div className="hidden lg:block">
          <div className="mb-1 flex items-center justify-between gap-2">
            <p className="text-sm text-dim">Recent</p>
            <Link to="/app/history" className="text-xs font-medium text-dim hover:text-fg">
              See all
            </Link>
          </div>
          {recent}
        </div>
      </div>
      </div>
      </div>
      <div className="relative min-w-0 space-y-5 border-t border-line pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
        {!simple && <MonthSummary />}
        <Tokens balances={balances} />
      </div>
      </div>
    </motion.section>
  )
}

const TOKEN_NAMES: Record<string, string> = { USDC: 'USD Coin', USDT: 'Tether', XLM: 'Stellar Lumens', STRK: 'Starknet', ETH: 'Ether', SUI: 'Sui', SOL: 'Solana', BNB: 'BNB', POL: 'Polygon', AVAX: 'Avalanche', BTC: 'Bitcoin', TRX: 'Tron', APT: 'Aptos', MON: 'Monad' }

const SHOWN = 4

/**
 * Tokens at a glance, inside the balance card; charts, profit and allocation live on the Tokens page.
 * Built to hold many chains: largest first, a compact divided list, the top few shown and the rest
 * behind "Show all".
 */
function Tokens({ balances }: { balances?: Record<string, string> }) {
  const w = useWorth(balances)
  const [all, setAll] = useState(false)
  const pinned = useHomePrefs().pinned
  const rows = w.rows
    .filter((r) => r.amount > 0 || r.symbol === 'USDC' || r.symbol === 'SOL')
    .sort((a, b) => Number(pinned.includes(b.symbol)) - Number(pinned.includes(a.symbol)) || (b.usd ?? 0) - (a.usd ?? 0) || a.symbol.localeCompare(b.symbol))
  const spark = useSparks(rows.slice(0, all ? rows.length : SHOWN).map((r) => r.symbol))
  const shown = all ? rows : rows.slice(0, SHOWN)
  const more = rows.length - SHOWN
  const noSolana = !useMySolana().length
  const dismissed = useHomePrefs().dismissed ?? []
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-dim">
          Tokens{rows.length > 1 && <span className="ml-1.5 tabular-nums text-faint">{rows.length}</span>}
        </p>
        <Link to="/app/portfolio" className="text-xs font-medium text-dim hover:text-fg">
          Charts and profit
        </Link>
      </div>
      {!balances ? (
        <Skeleton className="mt-2 h-24" />
      ) : (
        <div className="mt-2 overflow-hidden rounded-2xl bg-raise/60">
          <ul className="divide-y divide-line">
            {shown.map((r) => (
              <li key={r.symbol} className="flex items-center">
                <Link to={COINGECKO[r.symbol] ? `/app/market?coin=${COINGECKO[r.symbol]}` : '/app/portfolio'} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3.5 transition-colors hover:bg-raise">
                  <TokenLogo symbol={r.symbol} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{TOKEN_NAMES[r.symbol] ?? r.symbol}</span>
                    {r.symbol === 'USDC' && <UsdcWhere />}
                    {r.change !== 0 && !STABLE.has(r.symbol) && (
                      <span className="block text-xs tabular-nums">
                        {/* Yesterday's price, then today's, for one coin. */}
                        {r.price !== null && w.rate && (
                          <span className="text-dim">
                            {unitPrice((r.price / (1 + r.change / 100)) * w.rate)} → {unitPrice(r.price * w.rate)}{' '}
                          </span>
                        )}
                        <span className={r.change >= 0 ? 'text-mint' : 'text-bad'}>
                          {r.change >= 0 ? '+' : '−'}
                          {Math.abs(r.change).toFixed(2)}%
                        </span>
                      </span>
                    )}
                  </span>
                  {spark[r.symbol] && spark[r.symbol].length > 2 && (
                    <span className="hidden w-16 shrink-0 sm:block" aria-hidden>
                      <Sparkline quiet values={spark[r.symbol].map((p) => p[1])} up={spark[r.symbol].at(-1)![1] >= spark[r.symbol][0][1]} />
                    </span>
                  )}
                  <Amount ngn={r.usd !== null && w.rate ? r.usd * w.rate : null} sub={`${+r.amount.toFixed(4)} ${r.symbol}`} size="sm" />
                </Link>
                <button
                  type="button"
                  onClick={() => setHomePrefs({ pinned: pinned.includes(r.symbol) ? pinned.filter((x) => x !== r.symbol) : [...pinned, r.symbol] })}
                  aria-label={pinned.includes(r.symbol) ? `Unpin ${r.symbol}` : `Pin ${r.symbol} to the top`}
                  aria-pressed={pinned.includes(r.symbol)}
                  className={cx('grid size-9 shrink-0 place-items-center', pinned.includes(r.symbol) ? 'text-warn' : 'text-faint hover:text-dim')}
                >
                  <Star className={cx('size-3.5', pinned.includes(r.symbol) && 'fill-current')} />
                </button>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <button type="button" onClick={() => setAll((a) => !a)} className="flex min-h-11 w-full items-center justify-center gap-1 border-t border-line py-3 text-xs font-medium text-dim hover:text-fg">
              {all ? 'Show less' : `Show ${more} more`}
              <ChevronDown className={cx('size-3.5 transition-transform', all && 'rotate-180')} />
            </button>
          )}
        </div>
      )}
      {noSolana && !dismissed.includes('solana') && (
        <div className="mt-2 flex items-center gap-2 px-1">
          <Link to="/app/solana" className="flex flex-1 items-center gap-2 text-xs font-medium text-dim hover:text-fg">
            <TokenLogo symbol="SOL" /> Add your Solana wallet to see your SOL here
          </Link>
          <button type="button" onClick={() => setHomePrefs({ dismissed: [...dismissed, 'solana'] })} aria-label="Hide this" title="Hide this" className="grid size-8 place-items-center rounded-full text-faint hover:bg-raise hover:text-fg">
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * The last 7 days of the balance, worked back from today's balance and the payments in history
 * (valued at today's prices), with the change over the week. Hidden until history has loaded,
 * and while balances are hidden.
 */
function Trend({ now, rows, worth }: { now: number | null; rows: Row[] | null; worth: Worth }) {
  const hidden = useStore((s) => s.hideBalance)
  const held = worth.rows.filter((r) => r.amount > 0 && !STABLE.has(r.symbol))
  const prices = useSparks(held.map((r) => r.symbol))
  const [open, setOpen] = useState(false)
  if (now === null || !rows || hidden || !worth.rate) return null
  const rate = worth.rate
  const perAsset = (asset?: string) => {
    const p = worth.rows.find((r) => r.symbol === asset)?.price ?? (asset === 'USDC' ? 1 : null)
    return p !== null ? p * rate : null
  }
  const valueOf = (r: Row) => {
    if (r.status === 'failed') return 0
    const per = perAsset(r.asset)
    const v = r.amount && per ? Number(r.amount) * per : (r.ngn ?? 0)
    return r.dir === 'in' ? v : -v
  }
  // How much of a token came in (or went out, negative) since `cut`.
  const movedSince = (symbol: string, cut: number) =>
    rows.reduce((n, r) => (r.status !== 'failed' && r.asset === symbol && r.amount && r.at >= cut ? n + (r.dir === 'in' ? 1 : -1) * Number(r.amount) : n), 0)
  // What price moves did to the balance since `cut`: what was held then, times how far each price moved.
  const priceEffect = (cut: number) =>
    held.reduce((n, r) => {
      const then = priceAt(prices[r.symbol], cut)
      if (then === null || r.price === null) return n
      return n + Math.max(0, r.amount - movedSince(r.symbol, cut)) * (r.price - then) * rate
    }, 0)
  const paidSince = (cut: number) => rows.filter((r) => r.at >= cut).reduce((n, r) => n + valueOf(r), 0)
  const end = new Date()
  end.setHours(24, 0, 0, 0)
  const DAY = 86_400_000
  // Balance at the end of each of the last 7 days, oldest first, then now: payments and price moves both counted.
  const cuts = Array.from({ length: 7 }, (_, i) => end.getTime() - (7 - i) * DAY)
  const points = cuts.map((c) => now - paidSince(c) - priceEffect(c)).concat(now)
  const payments = paidSince(cuts[0])
  const market = priceEffect(cuts[0])
  const change = payments + market
  if (points.every((p) => Math.abs(p - points[0]) < 1)) return null
  const signed = (n: number) => `${n >= 0 ? '+' : '−'}${ngnFmt(Math.abs(n))}`
  return (
    <div className="relative mt-4">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-3 rounded-full text-left" title="Tap to see what changed">
        <span className="[&_svg]:h-8 [&_svg]:w-28">
          <Sparkline quiet values={points.map((p) => Math.max(0, p))} up={change >= 0} />
        </span>
        <span className={cx('text-sm font-medium tabular-nums', change >= 0 ? 'text-mint' : 'text-bad')}>
          {signed(change)}
          <span className="ml-1 font-normal text-dim">this week</span>
        </span>
        <ChevronDown className={cx('size-3.5 text-dim transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <dl className="mt-2 grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-xs">
          <dt className="text-dim">{payments >= 0 ? 'Received more than you sent' : 'Sent more than you received'}</dt>
          <dd className={cx('text-right tabular-nums', payments >= 0 ? 'text-mint' : 'text-bad')}>{signed(payments)}</dd>
          <dt className="text-dim">Token prices {market >= 0 ? 'went up' : 'went down'}</dt>
          <dd className={cx('text-right tabular-nums', market >= 0 ? 'text-mint' : 'text-bad')}>{signed(market)}</dd>
          <dt className="col-span-2 pt-1 text-faint">Counted at today's dollar rate. Payments are valued at today's prices.</dt>
        </dl>
      )}
    </div>
  )
}

/** Dollar-pegged coins: no price line, no price effect. */
const STABLE = new Set(['USDC', 'USDT'])

/** The price at `t`: the last point at or before it, or the first one. */
function priceAt(series: [number, number][] | undefined, t: number) {
  if (!series?.length) return null
  let p = series[0][1]
  for (const [at, v] of series) {
    if (at > t) break
    p = v
  }
  return p
}

/** A token's price in naira, with sensible decimals for cheap and dear coins alike. */
function unitPrice(n: number) {
  // Short above a million, so yesterday → today fits on one line: ₦2.29M → ₦2.21M.
  if (n >= 1e9) return `₦${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `₦${(n / 1e6).toFixed(2)}M`
  if (n >= 1e5) return `₦${(n / 1e3).toFixed(0)}K`
  if (n >= 1000) return ngnFmt(Math.round(n)).replace(/\.00$/, '')
  if (n >= 1) return ngnFmt(n)
  return `₦${n.toPrecision(3)}`
}

/** Under the USDC row: where the dollars are, when they are on more than one network. */
function UsdcWhere() {
  const { rows } = useUsdcNetworks()
  if (!rows || rows.length < 2) return null
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-dim">
      {rows.slice(0, 4).map((r) => (
        <span key={r.network} className="inline-flex items-center gap-1 tabular-nums">
          <NetworkLogo network={r.network} className="size-3.5" />
          {r.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })}
        </span>
      ))}
    </span>
  )
}

/** Seven days of each token's dollar price as [time, price] pairs, for a small line on its row. USD-pegged coins are skipped. */
const sparkCache = new Map<string, Promise<[number, number][]>>()
function useSparks(symbols: string[]) {
  const [data, setData] = useState<Record<string, [number, number][]>>({})
  const key = symbols.join()
  useEffect(() => {
    let live = true
    for (const s of symbols) {
      const id = COINGECKO[s]
      if (!id || STABLE.has(s)) continue
      if (!sparkCache.has(id)) sparkCache.set(id, market.history(id, 7).then((h) => h.prices.map((p) => [p[0], p[1]] as [number, number]), () => (sparkCache.delete(id), [])))
      sparkCache.get(id)!.then((v) => live && setData((d) => (d[s] ? d : { ...d, [s]: v })))
    }
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return data
}
