import { useCallback } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { ArrowRight, Plus, Receipt } from 'lucide-react'
import { AsksForYou, BillReminders, InsightsCard, InstallCard, MonthCard, PotsCard } from '../../components/HomeCards'
import { ReceiveIcon, SendIcon } from '../../components/NavIcons'
import { BalanceEye, Money } from '../../components/Privacy'
import { Amount, PullToRefresh, haptic } from '../../components/Pro'
import { SetupChecklist } from '../../components/SetupChecklist'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { UsernameRenewal } from '../../components/Username'
import { Panel, Skeleton, SkeletonLines, cx, rise } from '../../components/ui'
import { useStore } from '../../lib/store'
import { useWorth } from '../../lib/worth'
import { ngn as ngnFmt, token, usd } from '../../lib/format'
import { HistoryButton, HistoryEmpty, HistoryRows, useHistory } from './StellarActivity'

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

const ACTIONS = [
  { to: '/app/pay', label: 'Pay', icon: SendIcon, primary: true },
  { to: '/app/receive', label: 'Receive', icon: ReceiveIcon },
  { to: '/app/buy', label: 'Add money', icon: Plus },
  { to: '/app/bills', label: 'Bills', icon: Receipt },
]

function Inner() {
  const { state, reload } = useStellarState()
  const history = useHistory()
  const refresh = useCallback(async () => {
    await Promise.all([Promise.resolve(reload()), history.tl.reload()])
  }, [reload, history.tl])
  return (
    <PullToRefresh onRefresh={refresh}>
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        <BalanceCard balances={state?.balances} />
        <AsksForYou />
        <BillReminders />
        <InsightsCard />
        <InstallCard />
        <UsernameRenewal />
        <SetupChecklist />
        <Panel className="lg:col-span-2" label="Recent" aside={<HistoryButton className="h-7 border-0 px-2 text-xs" />}>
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
        <PotsCard />
        <MonthCard />
        <TokensCard balances={state?.balances} />
      </motion.div>
    </PullToRefresh>
  )
}

/** The balance in naira, kobo smaller, and the four things people do most. */
function BalanceCard({ balances }: { balances?: Record<string, string> }) {
  const w = useWorth(balances)
  const name = useStore((s) => s.account?.passkey.label)
  const hidden = useStore((s) => s.hideBalance)
  const usdc = Number(balances?.USDC ?? 0)
  const xlm = Number(balances?.XLM ?? 0)
  // If a price is missing, show what is priced rather than nothing.
  const ngn = w.ngn ?? (w.rate ? w.rows.reduce((n, r) => n + (r.usd ?? 0), 0) * w.rate : null)
  return (
    <motion.section variants={rise} className="theme-dark relative overflow-hidden rounded-[28px] bg-panel p-5 text-fg shadow-[var(--k-shadow)] sm:p-7 lg:col-span-3">
      <div aria-hidden className="pointer-events-none absolute -top-24 -right-20 size-72 rounded-full bg-acid/10 blur-3xl" />
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm text-dim">
            {name ? `${name}'s balance` : 'Balance'}
            <BalanceEye className="size-7" />
          </p>
          <p className="sr-only" aria-live="polite" aria-atomic>
            {balances && !hidden && ngn !== null ? `Balance ${ngnFmt(ngn)}` : ''}
          </p>
          <div className="mt-2" aria-hidden={!!balances && !hidden && ngn !== null}>
            {balances ? (
              <Money dots={<span className="font-display text-5xl font-semibold sm:text-6xl">₦••••••</span>}>
                <Amount ngn={ngn} size="xl" align="left" rolling sub={w.usd !== null ? `${usd(w.usd)} · ${token(usdc, 'USDC')}${xlm ? ` · ${token(xlm, 'XLM', 2)}` : ''}` : undefined} />
              </Money>
            ) : (
              <Skeleton className="h-14 w-64" />
            )}
          </div>
        </div>
        <HistoryButton className="shrink-0 border-line bg-raise/60" />
      </div>
      <div className="relative mt-6 grid grid-cols-4 gap-2 sm:max-w-md sm:gap-4">
        {ACTIONS.map((a) => (
          <Link key={a.to} to={a.to} onClick={() => haptic()} className="group flex flex-col items-center gap-2 text-xs font-medium sm:text-sm">
            <span className={cx('grid size-13 place-items-center rounded-full transition-transform group-hover:-translate-y-0.5 group-active:scale-95 sm:size-14', a.primary ? 'bg-acid text-on-acid shadow-[0_10px_24px_-10px] shadow-acid/60' : 'bg-raise text-fg')}>
              <a.icon className="size-5" strokeWidth={2} />
            </span>
            {a.label}
          </Link>
        ))}
      </div>
    </motion.section>
  )
}

/** Tokens at a glance; charts, profit and allocation live on the Tokens page. */
function TokensCard({ balances }: { balances?: Record<string, string> }) {
  const w = useWorth(balances)
  return (
    <Panel label="Tokens" aside={<Link to="/app/portfolio" className="text-xs font-medium text-dim hover:text-fg">Charts and profit</Link>}>
      <ul className="divide-y divide-line">
        {w.rows
          .filter((r) => r.amount > 0 || r.symbol === 'USDC')
          .map((r) => (
            <li key={r.symbol} className="flex items-center gap-3 px-5 py-3">
              <span className={cx('grid size-9 place-items-center rounded-full font-display text-[10px] font-bold', r.symbol === 'USDC' ? 'bg-[#2775ca] text-white' : 'bg-fg text-ink')}>{r.symbol}</span>
              <span className="min-w-0 flex-1 text-sm font-medium">{r.symbol === 'USDC' ? 'USD Coin' : r.symbol === 'XLM' ? 'Stellar Lumens' : r.symbol}</span>
              <Amount ngn={r.usd !== null && w.rate ? r.usd * w.rate : null} sub={`${+r.amount.toFixed(4)} ${r.symbol}`} size="sm" />
            </li>
          ))}
      </ul>
    </Panel>
  )
}
