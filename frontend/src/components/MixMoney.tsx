/** Everything My Mix counts, read network by network, and Home's note when a saved mix has drifted. */
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChartPie, X } from 'lucide-react'
import { COINS, planMix, savedMix, stillMoving, type Held, type Mix, type Plan } from '../lib/mix'
import { btc, COINGECKO, crossChain, evmWallet, market, stellar, sui } from '../lib/stellar'
import { pendingOrders } from './PendingOrders'
import { usePrivate } from './StellarGate'
import { Panel } from './ui'

export interface MixMoney {
  held: Held[]
  prices: Record<string, number>
  /** Networks that could not be read. No plan is made without them: missing money would look like money spent. */
  unread: string[]
  /** The coins this server can take to a network of their own. */
  coins: string[]
  /** Swaps and purchases on their way: their money is in none of the balances. */
  moving: string[]
}

async function read(wallet: string): Promise<MixMoney> {
  const unread: string[] = []
  const missing = (network: string) => () => (unread.push(network), null)
  const [state, evmCfg, suiCfg, bitcoin, prices, orders, burns] = await Promise.all([
    stellar.state(wallet).catch(missing('Stellar')),
    evmWallet.config().catch(missing('Base')),
    sui.config().catch(missing('Sui')),
    btc.get(wallet).catch(missing('Bitcoin')),
    market.prices(COINS.map((c) => COINGECKO[c.symbol]!)).catch(() => ({}) as Record<string, { usd: number }>),
    pendingOrders(wallet).catch(() => []),
    evmWallet.burns(wallet).then((r) => r.items.filter((b) => b.status === 'burning' || b.status === 'minting'), () => []),
  ])
  const nets = evmCfg?.enabled ? (evmCfg.networks ?? []) : []
  const suiOn = !!suiCfg?.enabled && suiCfg.network === 'mainnet'
  const [evm, suiHome, inj] = await Promise.all([
    nets.length ? evmWallet.home(wallet).catch(missing('Base')) : null,
    suiOn ? sui.home(wallet).catch(missing('Sui')) : null,
    nets.some((n) => n.id === 'injective') ? crossChain.injective(wallet).then((r) => r.swaps.filter((s) => s.stage !== 'done'), () => []) : [],
  ])
  const held: Held[] = []
  const add = (symbol: string, network: string, where: string, amount: unknown) => Number(amount) > 0 && held.push({ symbol, network, where, amount: Number(amount) })
  for (const s of ['USDC', 'XLM'] as const) add(s, 'Stellar', 'stellar', state?.balances?.[s])
  for (const n of nets) {
    const at = evm?.networks.find((x) => x.id === n.id)
    if (evm && (!at || at.error)) unread.push(n.name)
    for (const s of new Set(['USDC', n.native])) add(s, n.name, n.id, at?.balances?.[s])
  }
  for (const s of ['USDC', 'SUI']) add(s, 'Sui', 'sui', suiHome?.balances[s])
  if (bitcoin?.enabled && bitcoin.address) {
    if (bitcoin.balanceKnown === false) unread.push('Bitcoin')
    add('BTC', 'Bitcoin', 'btc', bitcoin.sats / 1e8)
  }
  const on = (id: string) => nets.some((n) => n.id === id)
  const coins = COINS.filter((c) => c.where === 'stellar' || (c.where === 'btc' ? !!bitcoin?.enabled : c.where === 'sui' ? suiOn : on(c.where))).map((c) => c.symbol)
  return {
    held,
    prices: Object.fromEntries(COINS.flatMap((c) => (prices[COINGECKO[c.symbol]!]?.usd ? [[c.symbol, prices[COINGECKO[c.symbol]!]!.usd]] : []))),
    unread: [...new Set(unread)],
    coins,
    moving: [...orders.map((o) => o.title), ...burns.map((b) => `${b.amount} USDC from ${b.network}`), ...inj.map((s) => `${s.inj} INJ to USDC`)],
  }
}

/** Reads again when the page comes back into view (a step was done elsewhere), and every half minute. */
export function useMixMoney() {
  const money = usePrivate(read)
  const again = useCallback(() => void money.reload(), [money.reload])
  useEffect(() => {
    const run = () => !document.hidden && again()
    const t = setInterval(run, 30_000)
    document.addEventListener('visibilitychange', run)
    return () => (clearInterval(t), document.removeEventListener('visibilitychange', run))
  }, [again])
  return money
}

export const planOf = (m: MixMoney, mix: Mix): Plan | null => (m.unread.length ? null : planMix(m.held, m.prices, mix))

const LATER = 'klyro.mix.later'
const WEEK = 7 * 86_400_000
/** In points: closer than this is left alone, so ordinary price moves never nag. */
const FAR = 10

/** Home: only for someone who chose a mix, only when it is well off, and never while money is on its way. */
export function MixNudge({ wallet }: { wallet: string }) {
  const [mix] = useState(() => savedMix(wallet))
  const [away, setAway] = useState(() => Date.now() - Number(localStorage.getItem(LATER) ?? 0) < WEEK)
  return mix && !away ? <Nudge wallet={wallet} mix={mix} onLater={() => (localStorage.setItem(LATER, String(Date.now())), setAway(true))} /> : null
}
function Nudge({ wallet, mix, onLater }: { wallet: string; mix: Mix; onLater: () => void }) {
  const { data } = usePrivate(read)
  const plan = data && !data.moving.length ? planOf(data, mix) : null
  if (!plan?.steps.length || plan.off < FAR || stillMoving(wallet, plan.total)) return null
  const far = [...plan.rows].sort((a, b) => Math.abs(b.now - b.want) - Math.abs(a.now - a.want))[0]!
  return (
    <Panel
      className="lg:col-span-3"
      label="Your mix has moved"
      aside={
        <button type="button" onClick={onLater} className="grid size-6 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Not now">
          <X className="size-3.5" />
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-5">
        <p className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-sm">
          <ChartPie className="size-5 shrink-0 text-acid-ink" />
          <span>{COINS.find((c) => c.symbol === far.symbol)!.name} is {Math.round(far.now)}% of your money. You chose {far.want}%.</span>
        </p>
        <Link to="/app/mix" className="inline-flex h-10 items-center rounded-full border border-line px-4 text-sm font-medium hover:border-line-strong">See how to fix it</Link>
      </div>
    </Panel>
  )
}
