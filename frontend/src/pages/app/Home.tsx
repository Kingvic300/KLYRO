import { useWithGno } from '../../lib/gnoLite'
import { useCallback, useEffect, useState } from 'react'
import { TokenLogo, NetworkLogo } from '../../components/TokenLogo'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { COINGECKO, market } from '../../lib/stellar'
import { PendingOrders } from '../../components/PendingOrders'
import { RateCard } from '../../components/RateTools'
import { TopMovers } from '../../components/MarketTools'
import { CustomizeHome, Greeting, LastUpdated, RecentlyUsed, SHORTCUTS, setHomePrefs, useHomePrefs } from '../../components/HomeExtras'
import { motion } from 'motion/react'
import { ArrowRight, ChevronDown, Star } from 'lucide-react'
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
import { ngn as ngnFmt, token, usd } from '../../lib/format'
import { HistoryButton, HistoryEmpty, HistoryRows, useHistory, type Row } from './StellarActivity'
import { Sparkline } from '../../components/Charts'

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
  { target: 'pay', title: 'Pay anyone', body: 'Send to an @username, a phone number, a saved contact, or scan their code.' },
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
  useEffect(() => {
    if (balances) setUpdatedAt(Date.now())
  }, [balances])
  return (
    <PullToRefresh onRefresh={refresh}>
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        <BalanceCard balances={state ? balances : undefined} feesOwed={state?.feesOwed} rows={history.tl.data ? history.rows : null} simple={simple} updatedAt={updatedAt} />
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
        <Panel className="lg:col-span-3" label="Recent" aside={<HistoryButton className="h-7 border-0 px-2 text-xs" />}>
          <div className="px-3 pb-3 sm:px-4">
            {history.tl.needsSignIn ? (
              <button onClick={history.tl.signIn} className="w-full py-6 text-sm text-dim underline underline-offset-2">
                Confirm it's you to see your payments
              </button>
            ) : !history.tl.data ? (
              <SkeletonLines lines={5} className="py-4" />
            ) : history.rows.length === 0 ? (
              <HistoryEmpty />
            ) : (
              <>
                <HistoryRows rows={history.rows.slice(0, 6)} actions={false} />
                {history.rows.length > 6 && (
                  <Link to="/app/history" className="mt-1 flex items-center justify-center gap-1 rounded-2xl py-2.5 text-sm font-medium text-dim hover:bg-raise hover:text-fg">
                    See all {history.rows.length} <ArrowRight className="size-4" />
                  </Link>
                )}
              </>
            )}
          </div>
        </Panel>
      </motion.div>
      <Tour ready={!!state} steps={TOUR} />
    </PullToRefresh>
  )
}

/** The balance in naira, kobo smaller, and the four things people do most. */
function BalanceCard({ balances, feesOwed, rows, simple, updatedAt }: { balances?: Record<string, string>; feesOwed?: string; rows: Row[] | null; simple: boolean; updatedAt: number | null }) {
  const w = useWorth(balances)
  const shortcuts = useHomePrefs().shortcuts.filter((to) => SHORTCUTS[to])
  const name = useStore((s) => s.account?.passkey.label)
  const hidden = useStore((s) => s.hideBalance)
  const usdc = Number(balances?.USDC ?? 0)
  // Every other coin held, on any chain, largest in value first (dollars lead the line).
  const others = w.rows.filter((r) => r.symbol !== 'USDC' && r.amount > 0).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0))
  // If a price is missing, show what is priced rather than nothing.
  const ngn = w.ngn ?? (w.rate ? w.rows.reduce((n, r) => n + (r.usd ?? 0), 0) * w.rate : null)
  return (
    <motion.section variants={rise} className="theme-dark relative overflow-hidden rounded-[28px] bg-panel p-5 text-fg shadow-[var(--k-shadow)] sm:p-7 lg:col-span-3">
      <div aria-hidden className="pointer-events-none absolute -top-24 -right-20 size-72 rounded-full bg-acid/10 blur-3xl" />
      {/* Balance and actions on the left; the month beside them on wide screens, under them on phones. */}
      <div className="relative grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-8">
      <div className="min-w-0">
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
                <Amount ngn={ngn} size="xl" align="left" rolling sub={w.usd !== null ? [usd(w.usd), token(usdc, 'USDC'), ...others.slice(0, 3).map((r) => token(r.amount, r.symbol, r.amount >= 1 ? 2 : 4))].join(', ') : undefined} />
              </Money>
            ) : (
              <Skeleton className="h-14 w-64" />
            )}
          </div>
        </div>
        <HistoryButton className="shrink-0 border-line bg-raise/60" />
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
      <div className="relative mt-5 space-y-2">
        <RecentlyUsed />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <LastUpdated at={updatedAt} />
          <CustomizeHome />
        </div>
      </div>
      </div>
      <div className="relative min-w-0 space-y-5 border-t border-line pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
        <PendingOrders />
        {!simple && <RateCard />}
        {!simple && <MonthSummary />}
        <Tokens balances={balances} />
        {!simple && <TopMovers />}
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
                    {r.change !== 0 && r.symbol !== 'USDC' && r.symbol !== 'USDT' && (
                      <span className={cx('block text-xs tabular-nums', r.change >= 0 ? 'text-mint' : 'text-bad')}>
                        {r.change >= 0 ? '+' : '−'}
                        {Math.abs(r.change).toFixed(2)}% today
                      </span>
                    )}
                  </span>
                  {spark[r.symbol] && spark[r.symbol].length > 2 && (
                    <span className="hidden w-16 shrink-0 sm:block" aria-hidden>
                      <Sparkline values={spark[r.symbol]} up={spark[r.symbol].at(-1)! >= spark[r.symbol][0]} />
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
            <button type="button" onClick={() => setAll((a) => !a)} className="flex w-full items-center justify-center gap-1 border-t border-line py-2 text-xs font-medium text-dim hover:text-fg">
              {all ? 'Show less' : `Show ${more} more`}
              <ChevronDown className={cx('size-3.5 transition-transform', all && 'rotate-180')} />
            </button>
          )}
        </div>
      )}
      {noSolana && (
        <Link to="/app/solana" className="mt-2 flex items-center gap-2 px-1 text-xs font-medium text-dim hover:text-fg">
          <TokenLogo symbol="SOL" /> Add your Solana wallet to see your SOL here
        </Link>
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
  if (now === null || !rows || hidden || !worth.rate) return null
  const perAsset = (asset?: string) => {
    const p = worth.rows.find((r) => r.symbol === asset)?.price ?? (asset === 'USDC' ? 1 : null)
    return p !== null && worth.rate ? p * worth.rate : null
  }
  const valueOf = (r: Row) => {
    if (r.status === 'failed') return 0
    const per = perAsset(r.asset)
    const v = r.amount && per ? Number(r.amount) * per : (r.ngn ?? 0)
    return r.dir === 'in' ? v : -v
  }
  const end = new Date()
  end.setHours(24, 0, 0, 0)
  const DAY = 86_400_000
  // Balance at the end of each of the last 7 days, oldest first, then now.
  const points = Array.from({ length: 7 }, (_, i) => {
    const cut = end.getTime() - (7 - i) * DAY
    return now - rows.filter((r) => r.at >= cut).reduce((n, r) => n + valueOf(r), 0)
  }).concat(now)
  const change = now - points[0]
  if (points.every((p) => Math.abs(p - points[0]) < 1)) return null
  return (
    <div className="relative mt-4 flex items-center gap-3" title="Worked out from your payments at today's prices">
      <span className="[&_svg]:h-8 [&_svg]:w-28">
        <Sparkline values={points.map((p) => Math.max(0, p))} up={change >= 0} />
      </span>
      <span className={cx('text-sm font-medium tabular-nums', change >= 0 ? 'text-mint' : 'text-bad')}>
        {change >= 0 ? '+' : '−'}
        {ngnFmt(Math.abs(change))}
        <span className="ml-1 font-normal text-dim">this week</span>
      </span>
    </div>
  )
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

/** Seven days of each token's dollar price, for a small line on its row. USD-pegged coins are skipped. */
const sparkCache = new Map<string, Promise<number[]>>()
function useSparks(symbols: string[]) {
  const [data, setData] = useState<Record<string, number[]>>({})
  const key = symbols.join()
  useEffect(() => {
    let live = true
    for (const s of symbols) {
      const id = COINGECKO[s]
      if (!id || s === 'USDC' || s === 'USDT') continue
      if (!sparkCache.has(id)) sparkCache.set(id, market.history(id, 7).then((h) => h.prices.map((p) => p[1]), () => (sparkCache.delete(id), [])))
      sparkCache.get(id)!.then((v) => live && setData((d) => (d[s] ? d : { ...d, [s]: v })))
    }
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return data
}
