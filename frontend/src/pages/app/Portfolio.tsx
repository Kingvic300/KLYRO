/** Tokens page: what the wallet holds, its value and change, watchlist and spending. */
import { toast } from '../../components/Toast'
import { UsdcByNetwork } from '../../components/UsdcNetworks'
import { TokenLogo } from '../../components/TokenLogo'
import { useEffect, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowDownLeft, ArrowRight, Banknote, Eye, Link2, Plus, Search, Lightbulb, Star, Trash2, TrendingDown, TrendingUp, Wallet } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { Allocation, Bars, LineChart, Sparkline } from '../../components/Charts'
import { SignInPrompt, StellarGate, usePrivate, useStellarState } from '../../components/StellarGate'
import { AnimatedNumber, Button, Empty, Field, PageHead, Panel, Segmented, cx, rise, SkeletonLines } from '../../components/ui'
import { setState, useStore } from '../../lib/store'
import { COINGECKO, market, short, stellar } from '../../lib/stellar'
import { fmtNgn, useNgnRate } from '../../lib/worth'
import { SetupChecklist } from '../../components/SetupChecklist'
import { List, useChecks, useSolanaWatched } from './Solana'
import { removePoolAlert, usePoolAlerts } from '../../lib/poolAlerts'
import { HistoryButton } from './StellarActivity'
import { AllToUsdc, useToUsdc } from '../../components/AllToUsdc'

const NAMES: Record<string, string> = { stellar: 'Stellar (XLM)', 'usd-coin': 'USD Coin', bitcoin: 'Bitcoin', ethereum: 'Ethereum', solana: 'Solana', starknet: 'Starknet', sui: 'Sui' }
const ORDER = ['XLM', 'USDC', 'SOL', 'ETH', 'STRK', 'SUI']
const usd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export default function Portfolio() {
  return (
    <>
      <PageHead title="Tokens">What you hold, what it's worth, how it changed and where your money goes. Prices by CoinGecko: <a href="/coingecko" className="font-medium text-acid-ink underline underline-offset-2">see how Klyro uses it</a>.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

/** Holdings across the Stellar account and every watched wallet, by asset symbol. */
export function useHoldings() {
  const { state } = useStellarState()
  const wallets = useStore((s) => s.watchWallets)
  const [watched, setWatched] = useState<Record<string, number>>({})
  useEffect(() => {
    let live = true
    Promise.all(wallets.map((w) => market.balances(w.chain, w.address).then((r) => r.holdings, () => []))).then((all) => {
      if (!live) return
      const t: Record<string, number> = {}
      for (const h of all.flat()) t[h.symbol] = (t[h.symbol] ?? 0) + h.amount
      setWatched(t)
    })
    return () => {
      live = false
    }
  }, [wallets])
  return useMemo(() => {
    const t: Record<string, number> = { ...watched }
    for (const [k, v] of Object.entries(state?.balances ?? {})) t[k] = (t[k] ?? 0) + Number(v)
    return t
  }, [state, watched])
}

function Inner() {
  const holdings = useHoldings()
  const { state } = useStellarState()
  const costBasis = useStore((s) => s.costBasis)
  const snapshots = useStore((s) => s.netWorth)
  const symbols = ORDER.filter((s) => holdings[s] !== undefined)
  const [prices, setPrices] = useState<Record<string, { usd: number; usd_24h_change?: number }>>({})
  const [history, setHistory] = useState<{ t: number; v: number }[]>([])
  const [range, setRange] = useState<7 | 30 | 90 | 365>(30)
  const [gap, setGap] = useState<string[]>([])
  // The same line in naira: each day's value at that day's market rate, so it shows what the naira did to your money too.
  const [inNaira, setInNaira] = useState(false)
  const [fx, setFx] = useState<[number, number][]>([])
  const rate = useNgnRate()
  const toUsdc = useToUsdc()
  // Home and Swap link here with ?move=1, which opens "Move all to USDC".
  const [params, setParams] = useSearchParams()
  const [moving, setMoving] = useState(() => params.get('move') === '1')
  const canMove = toUsdc.legs.length > 0 || toUsdc.needsSignIn
  const closeMove = () => (setMoving(false), params.has('move') && setParams({}, { replace: true }))
  const mover = moving && <AllToUsdc className="lg:col-span-3" legs={toUsdc.legs} needsSignIn={toUsdc.needsSignIn} signIn={toUsdc.signIn} reload={toUsdc.reload} onClose={closeMove} />

  useEffect(() => {
    const ids = symbols.map((s) => COINGECKO[s]).filter(Boolean)
    if (!ids.length) return
    let tries = 0
    const load = () => market.prices(ids).then(setPrices, () => ++tries < 3 && setTimeout(load, 4000 * tries))
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols.join()])

  const rows = symbols.map((s) => {
    const p = prices[COINGECKO[s]]?.usd ?? (s === 'USDC' ? 1 : 0)
    const amount = holdings[s]
    const value = amount * p
    const basis = costBasis[s]
    return { s, amount, p, value, change: prices[COINGECKO[s]]?.usd_24h_change ?? 0, basis, pnl: basis ? (p - basis) * amount : null }
  })
  // SOL from added Solana wallets is already a row above; their other tokens are counted here. Kept
  // apart from the rows because a long-tail token can borrow a well-known symbol.
  const solana = useSolanaWatched()
  const solanaTokens = solana.flatMap((p) => p.tokens)
  const checks = useChecks(solanaTokens)
  const poolAlerts = usePoolAlerts()
  const others = solana.flatMap((p) => p.tokens).filter((t) => t.symbol !== 'SOL' || t.coinId !== 'solana')
  const counted = others.filter((t) => !t.thin)
  const extra = counted.reduce((a, t) => a + t.value, 0)
  const total = rows.reduce((a, r) => a + r.value, 0) + extra
  const dayChange =
    rows.reduce((a, r) => a + (r.value - r.value / (1 + r.change / 100)), 0) +
    counted.reduce((a, t) => a + (t.change24h === null || t.change24h <= -100 ? 0 : t.value - t.value / (1 + t.change24h / 100)), 0)

  // One snapshot per UTC day, so the history fills in as you use the app.
  useEffect(() => {
    if (!total) return
    const day = new Date().toISOString().slice(0, 10)
    setState((st) => ({ ...st, netWorth: [...st.netWorth.filter((x) => x.day !== day), { day, usd: total }].slice(-365) }))
  }, [total])

  // Value of what you hold now, over the chosen range. A holding whose history could not be loaded is named and left out, never counted as zero.
  useEffect(() => {
    const held = symbols.filter((s) => holdings[s] > 0)
    if (!held.length) return
    Promise.all(held.map((s) => market.history(COINGECKO[s], range).then((h) => ({ s, h: h.prices ?? [] }), () => ({ s, h: [] as [number, number][] })))).then((all) => {
      const ok = all.filter((a) => a.h.length)
      setGap(all.filter((a) => !a.h.length).map((a) => a.s))
      const base = ok[0]?.h ?? []
      setHistory(base.map(([t], i) => ({ t, v: ok.reduce((a, x) => a + (x.h[Math.min(i, x.h.length - 1)]?.[1] ?? 0) * holdings[x.s], 0) })))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols.join(), JSON.stringify(holdings), range])

  useEffect(() => {
    if (!inNaira) return
    market.ngnHistory(range).then((h) => setFx(h.prices), () => setFx([]))
  }, [inNaira, range])
  const nairaLine = useMemo(() => {
    if (!inNaira || !fx.length) return []
    return history.flatMap((p) => {
      let r: number | null = null
      for (const [t, v] of fx) if (t <= p.t + 43_200_000) r = v
      return r ? [{ t: p.t, v: p.v * r }] : []
    })
  }, [inNaira, fx, history])

  // A new wallet with nothing in it gets one clear next step instead of empty charts.
  const fresh = !!state && !extra && Object.values(holdings ?? {}).every((v) => !v)
  if (fresh)
    return (
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        {mover}
        {canMove && !moving && (
          <Panel className="lg:col-span-3" label="Coins on other networks">
            <div className="flex flex-wrap items-center justify-between gap-3 p-5">
              <p className="text-sm text-dim">Turn coins you hold on other networks into USDC in your Klyro balance.</p>
              <Button variant="primary" onClick={() => setMoving(true)}>Move all to USDC</Button>
            </div>
          </Panel>
        )}
        <AddMoney />
        <SetupChecklist />
        <Watchlist />
      </motion.div>
    )

  return (
    <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
      <Panel className="lg:col-span-2" label="Net worth" aside={<Wallet className="size-3.5 text-dim" />}>
        <div className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-display text-4xl font-semibold tracking-tight tabular-nums">
              {rate ? <AnimatedNumber value={total * rate} format={fmtNgn} /> : <AnimatedNumber value={total} format={usd} />}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {(canMove || moving) && (
                <Button variant="primary" onClick={() => setMoving(true)} disabled={moving}>
                  Move all to USDC
                </Button>
              )}
              <HistoryButton />
            </div>
          </div>
          <p className="mt-1 text-sm text-dim tabular-nums">
            {rate ? <>{usd(total)}, ₦{rate.toLocaleString('en-NG', { maximumFractionDigits: 2 })} per $1</> : 'Naira rate loading…'}
          </p>
          <p className={cx('mt-1 flex items-center gap-1 text-sm', dayChange >= 0 ? 'text-mint' : 'text-bad')}>
            {dayChange >= 0 ? <TrendingUp className="size-4" /> : <TrendingDown className="size-4" />}
            {dayChange >= 0 ? '+' : ''}
            {rate ? fmtNgn(dayChange * rate) : usd(dayChange)} today
          </p>
          <div className="mt-4">
            <div className="mb-2 flex flex-wrap gap-2">
              <Segmented value={range} onChange={setRange} options={[{ value: 7, label: '7D' }, { value: 30, label: '30D' }, { value: 90, label: '90D' }, { value: 365, label: '1Y' }]} />
              <Segmented value={inNaira ? 'ngn' : 'usd'} onChange={(v) => setInNaira(v === 'ngn')} options={[{ value: 'usd', label: '$' }, { value: 'ngn', label: '₦' }]} />
            </div>
            {inNaira ? (
              <LineChart label={`Value of your current holdings in naira, last ${range} days`} points={nairaLine} format={fmtNgn} />
            ) : (
              <LineChart label={`Value of your current holdings, last ${range} days`} points={history} />
            )}
            {gap.length > 0 && <p className="mt-1 text-xs text-warn">No price history for {gap.join(', ')}, so {gap.length > 1 ? 'they are' : 'it is'} left out of this line.</p>}
          </div>
          <p className="mt-2 text-xs text-dim">
            The line is today's holdings at each day's price. {snapshots.length > 1 ? `${snapshots.length} daily snapshots of your actual net worth are saved on this device.` : ''}
          </p>
        </div>
      </Panel>
      <UsdcByNetwork className="lg:self-start" />
      {mover}
      <Panel className="lg:self-start" label="Allocation">
        <div className="p-5">
          <Allocation parts={[...rows.map((r) => ({ label: r.s, v: r.value })), ...(extra ? [{ label: 'Solana tokens', v: extra }] : [])]} />
          {total > 0 && (
            <button
              type="button"
              onClick={() => {
                const parts = [...rows.map((r) => ({ s: r.s, v: r.value })), ...(extra ? [{ s: 'Solana tokens', v: extra }] : [])].filter((p) => p.v / total >= 0.01).sort((a, b) => b.v - a.v)
                const text = `My Klyro mix: ${parts.map((p) => `${Math.round((p.v / total) * 100)}% ${p.s}`).join(', ')}. https://klyro.usestakesync.xyz`
                const nav = navigator as Navigator & { share?: (d: { text: string }) => Promise<void> }
                if (nav.share) nav.share({ text }).catch(() => {})
                else navigator.clipboard.writeText(text).then(() => toast.success('Copied', 'Your mix, in percentages only.'), () => {})
              }}
              className="mt-4 text-sm font-medium text-dim underline underline-offset-2 hover:text-fg"
            >
              Share my mix (percentages only, no amounts)
            </button>
          )}
          {snapshots.length > 1 && (
            <p className="mt-3 text-xs text-dim">
              Net worth since {new Date(snapshots[0].day).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}: {usd(snapshots[0].usd)} → {usd(total)} ({total >= snapshots[0].usd ? '+' : ''}
              {snapshots[0].usd ? (((total - snapshots[0].usd) / snapshots[0].usd) * 100).toFixed(1) : '0'}%). This counts money you added or sent, not only price moves.
            </p>
          )}
        </div>
      </Panel>

      <Panel className="lg:col-span-3" label="Holdings and profit">
        <div>
          <table className="stack-table w-full text-sm sm:min-w-[640px]">
            <thead>
              <tr className="micro border-b border-line text-left">
                <th className="px-5 py-2 font-normal">Asset</th>
                <th className="px-3 py-2 text-right font-normal">Amount</th>
                <th className="px-3 py-2 text-right font-normal">Price</th>
                <th className="px-3 py-2 text-right font-normal">Value</th>
                <th className="px-3 py-2 text-right font-normal">In naira</th>
                <th className="px-3 py-2 text-right font-normal">Avg entry</th>
                <th className="px-5 py-2 text-right font-normal">Unrealized</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.s}>
                  <td data-label="Asset" className="px-5 py-2.5 font-medium"><span className="inline-flex items-center gap-2"><TokenLogo symbol={r.s} className="size-6" />{r.s}</span></td>
                  <td data-label="Amount" className="px-3 py-2.5 text-right font-mono">{r.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })}</td>
                  <td data-label="Price" className="px-3 py-2.5 text-right font-mono">{usd(r.p)}</td>
                  <td data-label="Value" className="px-3 py-2.5 text-right font-mono">{usd(r.value)}</td>
                  <td data-label="In naira" className="px-3 py-2.5 text-right font-mono">{rate ? fmtNgn(r.value * rate) : '…'}</td>
                  <td data-label="Avg entry" className="px-3 py-2.5 text-right">
                    <input
                      inputMode="decimal"
                      aria-label={`Average entry price of ${r.s}`}
                      placeholder="set"
                      defaultValue={r.basis ?? ''}
                      onBlur={(e) => {
                        const v = Number(e.target.value)
                        setState((s) => {
                          const costBasis = { ...s.costBasis }
                          if (v > 0) costBasis[r.s] = v
                          else delete costBasis[r.s]
                          return { ...s, costBasis }
                        })
                      }}
                      className="w-20 rounded-lg border border-line bg-ink px-2 py-1 text-right font-mono text-xs"
                    />
                  </td>
                  <td data-label="Unrealized" className={cx('px-5 py-2.5 text-right font-mono', r.pnl === null ? 'text-faint' : r.pnl >= 0 ? 'text-mint' : 'text-bad')}>
                    {r.pnl === null ? '—' : `${r.pnl >= 0 ? '+' : ''}${usd(r.pnl)} (${(((r.p - r.basis!) / r.basis!) * 100).toFixed(1)}%)`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t border-line px-5 py-2.5 text-xs text-dim">Set the average price you paid to see profit and loss. Watched wallets on other chains are included.</p>
      </Panel>

      <Panel
        className="lg:col-span-3"
        label="Solana tokens"
        aside={
          <Link to="/app/solana" className="text-xs font-medium text-dim hover:text-fg">
            {solana.length ? 'Look up another' : 'Add a wallet'}
          </Link>
        }
      >
        {solana.length ? (
          <>
            <List tokens={solanaTokens} checks={checks} money={(n) => (rate ? fmtNgn(n * rate) : usd(n))} />
            <p className="border-t border-line px-5 py-2.5 text-xs text-dim">
              Tokens with little money behind them are not counted.{' '}
              <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="underline">
                Data by CoinGecko
              </a>
            </p>
          </>
        ) : (
          <p className="p-5 text-sm text-dim">Add a Solana wallet to see every token in it, priced by CoinGecko, and count it in your net worth. Read-only.</p>
        )}
      </Panel>

      {poolAlerts.length > 0 && (
        <Panel className="lg:col-span-3" label="Pool alerts">
          <ul className="divide-y divide-line">
            {poolAlerts.map((a) => (
              <li key={a.mint} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="min-w-0 truncate">
                  {a.symbol}
                  <span className={cx('ml-2 text-xs', a.firedAt ? 'text-bad' : 'text-dim')}>{a.firedAt ? 'Fired: the money behind it dropped' : `Watching ${usd(a.from)} pooled`}</span>
                </span>
                <button onClick={() => removePoolAlert(a.mint)} className="shrink-0 text-faint hover:text-bad" aria-label={`Remove the ${a.symbol} alert`}>
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Spending />
      <Watchlist />
      <ActivitySearch />
    </motion.div>
  )
}

const WAYS = [
  { to: '/app/buy', icon: Banknote, title: 'Buy with naira', body: 'Bank transfer from any Nigerian bank. Arrives as USDC.' },
  { to: '/app/receive', icon: ArrowDownLeft, title: 'From a wallet or exchange', body: 'Your Stellar deposit address for USDC or XLM.' },
  { to: '/app/requests', icon: Link2, title: 'Ask someone to pay you', body: 'Send a payment link on WhatsApp.' },
]

/** Home for a wallet with no money yet. */
function AddMoney() {
  return (
    <Panel className="lg:col-span-3" aside={<HistoryButton />} label="Your wallet is ready">
      <div className="p-5 sm:p-8">
        <p className="font-display text-4xl font-semibold tracking-tight">Add money to start</p>
        <p className="mt-2 max-w-lg text-sm text-dim">Pay anyone by name, send money in a link, buy airtime and cash out to your bank. The small network fee comes out of the payment, so you never need a gas token.</p>
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          {WAYS.map((w, i) => (
            <Link key={w.to} to={w.to} className={cx('group flex flex-col gap-3 rounded-2xl border p-5 transition-colors', i === 0 ? 'border-acid bg-acid/10' : 'border-line hover:border-acid')}>
              <span className={cx('grid size-11 place-items-center rounded-xl', i === 0 ? 'bg-acid text-on-acid' : 'bg-raise')}>
                <w.icon className="size-5" />
              </span>
              <span>
                <span className="flex items-center gap-1 font-medium">
                  {w.title} <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
                </span>
                <span className="mt-1 block text-sm text-dim">{w.body}</span>
              </span>
            </Link>
          ))}
        </div>
      </div>
    </Panel>
  )
}

function Spending() {
  const ins = usePrivate((a) => stellar.insights(a))
  return (
    <Panel className="lg:col-span-2" label="Spending" aside={<Lightbulb className="size-3.5 text-dim" />}>
      {ins.needsSignIn ? (
        <SignInPrompt onSignIn={ins.signIn} what="your spending" />
      ) : !ins.data ? (
        <SkeletonLines lines={4} className="p-5" />
      ) : (
        <div className="grid gap-5 p-5 sm:grid-cols-[1fr_14rem]">
          <div>
            {ins.data.sentences.map((s) => (
              <p key={s} className="text-sm">
                {s}
              </p>
            ))}
            <div className="mt-4">
              <Bars label="Spent per week, last 8 weeks" bars={ins.data.weeks.map((w) => ({ label: new Date(w.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), v: w.usd, note: `${w.count} payment${w.count === 1 ? '' : 's'}` }))} />
            </div>
          </div>
          <div>
            <p className="micro mb-2">Top recipients, 30 days</p>
            <ul className="space-y-1.5 text-sm">
              {ins.data.topRecipients.length === 0 && (
                <li className="text-dim">
                  Nobody yet.{' '}
                  <Link to="/app/pay" className="font-medium text-fg hover:underline">
                    Make a payment
                  </Link>
                </li>
              )}
              {ins.data.topRecipients.map((r) => (
                <li key={r.address} className="flex justify-between gap-2">
                  <span className="font-mono">{short(r.address)}</span>
                  <span className="font-mono text-dim">{usd(r.usd)}</span>
                </li>
              ))}
            </ul>
            <p className="micro mt-4 mb-1">This month</p>
            <p className="font-display text-2xl font-semibold">{usd(ins.data.monthUsd)}</p>
          </div>
        </div>
      )}
    </Panel>
  )
}

function Watchlist() {
  const ids = useStore((s) => s.watchlist)
  const [prices, setPrices] = useState<Record<string, { usd: number; usd_24h_change?: number }>>({})
  const [spark, setSpark] = useState<Record<string, number[]>>({})
  const [q, setQ] = useState('')
  const [found, setFound] = useState<{ id: string; name: string; symbol: string; thumb: string; verified: boolean }[]>([])
  const [sort, setSort] = useState<'added' | 'name' | 'price' | 'change'>(() => (localStorage.getItem('klyro.watchSort') as 'added') || 'added')
  const nameOf = (id: string) => NAMES[id] ?? id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  const sorted = [...ids].sort((a, b) =>
    sort === 'name' ? nameOf(a).localeCompare(nameOf(b)) : sort === 'price' ? (prices[b]?.usd ?? 0) - (prices[a]?.usd ?? 0) : sort === 'change' ? (prices[b]?.usd_24h_change ?? -999) - (prices[a]?.usd_24h_change ?? -999) : 0,
  )
  useEffect(() => {
    if (!ids.length) return
    market.prices(ids).then(setPrices, () => {})
    ids.forEach((id) => market.history(id, 7).then((h) => setSpark((s) => ({ ...s, [id]: h.prices.map((p) => p[1]) })), () => {}))
  }, [ids])
  useEffect(() => {
    if (q.trim().length < 2) return setFound([])
    const t = setTimeout(() => market.search(q.trim()).then((r) => setFound(r.coins), () => {}), 350)
    return () => clearTimeout(t)
  }, [q])
  return (
    <Panel label="Watchlist" aside={<Eye className="size-3.5 text-dim" />}>
      <div className="p-5">
        {ids.length > 1 && (
          <label className="mb-3 flex items-center gap-2 text-xs text-dim">
            Sort by
            <select value={sort} onChange={(e) => (setSort(e.target.value as typeof sort), localStorage.setItem('klyro.watchSort', e.target.value))} className="h-8 rounded-lg border border-line bg-ink px-2 text-xs text-fg">
              <option value="added">Order added</option>
              <option value="name">Name</option>
              <option value="price">Price</option>
              <option value="change">Today's change</option>
            </select>
          </label>
        )}
        <ul className="space-y-2.5">
          {sorted.map((id) => {
            const p = prices[id]
            const ch = p?.usd_24h_change ?? 0
            return (
              <li key={id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm">{NAMES[id] ?? id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}</span>
                <span className="flex items-center gap-2">
                  <Sparkline values={spark[id] ?? []} up={ch >= 0} />
                  <span className="w-20 text-right">
                    <span className="block font-mono text-sm">{p ? usd(p.usd) : '…'}</span>
                    <span className={cx('block text-xs', ch >= 0 ? 'text-mint' : 'text-bad')}>
                      {ch >= 0 ? '+' : ''}
                      {ch.toFixed(2)}%
                    </span>
                  </span>
                  <button onClick={() => setState((s) => ({ ...s, watchlist: s.watchlist.filter((x) => x !== id) }))} className="text-faint hover:text-bad" aria-label={`Remove ${id}`}>
                    <Trash2 className="size-3.5" />
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
        <Field className="mt-4" label="Add a token" placeholder="Search by name or symbol" value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="mt-2 space-y-1">
          {found.map((c) => (
            <li key={c.id}>
              <button
                disabled={ids.includes(c.id)}
                onClick={() => (setState((s) => ({ ...s, watchlist: [...s.watchlist, c.id].slice(-20) })), setQ(''))}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-raise disabled:opacity-40"
              >
                <img src={c.thumb} alt="" className="size-4 rounded-full" />
                {c.name} <span className="text-dim uppercase">{c.symbol}</span>
                {c.verified && <Star className="size-3 text-acid-ink" aria-label="Top 500 by market cap" />}
                <Plus className="ml-auto size-3.5 text-dim" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}

const EXAMPLES = ['payments last month over $20', 'failed payments in the last 7 days', 'sign-ins this week', 'xlm sent today']

/** Searches the person saved, kept on this device. */
const SAVED = 'klyro.savedSearches'
const readSaved = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? '[]')
  } catch {
    return []
  }
}

export function ActivitySearch() {
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('')
  const [saved, setSaved] = useState(readSaved)
  const keep = (list: string[]) => {
    setSaved(list)
    try {
      localStorage.setItem(SAVED, JSON.stringify(list))
    } catch {
      /* storage blocked: kept for this visit only */
    }
  }
  const res = usePrivate((a) => (asked ? stellar.search(a, asked) : Promise.resolve(null)), [asked])
  return (
    <Panel className="lg:col-span-3" label="Search your activity" aside={<Search className="size-3.5 text-dim" />}>
      <div className="p-5">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            setAsked(q.trim())
          }}
          className="flex gap-2"
        >
          <Field className="flex-1" label="Ask in plain words, or paste an address or transaction hash" placeholder="Show me every payment I made last month over $20" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        {saved.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-faint">Saved</span>
            {saved.map((x) => (
              <span key={x} className="flex items-center rounded-full border border-line-strong text-xs">
                <button onClick={() => (setQ(x), setAsked(x))} className="py-1 pr-1 pl-2.5 hover:text-fg">
                  {x}
                </button>
                <button onClick={() => (keep(saved.filter((y) => y !== x)), toast.undo('Search removed', () => keep(readSaved().includes(x) ? readSaved() : [x, ...readSaved()])))} aria-label={`Remove saved search ${x}`} className="grid size-6 place-items-center rounded-full text-faint hover:text-fg">
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {EXAMPLES.filter((x) => !saved.includes(x)).map((x) => (
            <button key={x} onClick={() => (setQ(x), setAsked(x))} className="rounded-full border border-line px-2.5 py-1 text-xs text-dim hover:text-fg">
              {x}
            </button>
          ))}
        </div>
        {res.needsSignIn && <SignInPrompt onSignIn={res.signIn} what="your activity" />}
        {res.data && (
          <motion.div variants={rise} initial="hidden" animate="show" className="mt-4">
            <p className="text-xs text-dim">
              Understood as:{' '}
              {Object.entries(res.data.filter)
                .map(([k, v]) => `${k} ${Array.isArray(v) ? v.join('/') : typeof v === 'string' && v.includes('T') ? new Date(v).toLocaleDateString() : v}`)
                .join(', ') || 'everything'}
              . {res.data.items.length} result{res.data.items.length === 1 ? '' : 's'}, {usd(res.data.totalUsd)} in total.
              {asked && !saved.includes(asked) && (
                <button onClick={() => keep([asked, ...saved].slice(0, 12))} className="ml-2 font-medium text-acid-ink">
                  Save this search
                </button>
              )}
            </p>
            {res.data.items.length === 0 ? (
              <Empty icon={<Search className="size-5" />} title="Nothing matches" />
            ) : (
              <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
                {res.data.items.map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className={cx(i.status === 'failed' && 'text-bad')}>{i.title}</span>
                    <span className="shrink-0 text-xs text-dim">
                      {i.usd ? `${usd(i.usd)}, ` : ''}
                      {new Date(i.at).toLocaleString()}
                      {i.tx && i.kind === 'transfer' && (
                        <a href={`/receipt/${i.tx}`} className="ml-2 text-acid-ink">
                          receipt
                        </a>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </motion.div>
        )}
      </div>
    </Panel>
  )
}
