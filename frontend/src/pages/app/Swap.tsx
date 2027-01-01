/** Swapping between tokens in the wallet, or into a token on another chain. */
import { ServiceNotice } from '../../components/ServiceNotice'
import { Busy } from '../../components/Spin'
import { Approx } from '../../components/Money'
import { useBackToClose } from '../../lib/backToClose'
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { NetworkLogo, TokenLogo, hasTokenLogo } from '../../components/TokenLogo'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDownUp, ArrowUpRight, Check, ChevronDown, Search, X } from 'lucide-react'
import { BigAmount, Button, PageHead, Panel, Segmented, cx, Skeleton, SkeletonPanel } from '../../components/ui'
import { maxSpend } from '../../lib/max'
import { SuiSend, useSuiHome } from '../../components/SuiSend'
import { BtcSwap } from '../../components/BtcSwap'
import { InjSwap } from '../../components/InjSwap'
import { injectiveAddress } from '../../lib/injective'
import { CIRCLE_SWAP_FROM, CircleSwap, OneTapSwap, openCircleSwap } from '../../components/CircleSwap'
import { COINGECKO, bridge, btc, crossChain, evmCoins, evmWallet, market, myAddress, receiveCrypto, sameToken, starknetSwap, stellarSwap, sui, type BridgeDestination, type BridgeOrder } from '../../lib/stellar'
import { BridgedOut } from '../../components/SwapSteps'
import { bridgeWait } from '../../lib/wait'
import { HeldSwap, type HeldCoin } from '../../components/HeldSwap'
import type { ReceiveSource } from '../../lib/stellar'
import { StellarGate } from '../../components/StellarGate'
import { MakeBitcoin } from '../../components/MakeBitcoin'
import { ownAddressFor } from '../../lib/ownAddress'
import { useMySolana } from '../../lib/solanaWallet'
import { refreshStarknet, useStarknetConfig, useStarknetState, useWalletBalances } from '../../components/StarknetState'
import { reviewStellar } from '../../components/StellarReview'
import { toast } from '../../components/Toast'
import { SellCheckCard } from './Solana'
import { askedSwap } from '../../lib/mix'
import { fmtNgn, useNgnRate } from '../../lib/worth'

// Gno's signing code is large: loaded only when GNOT is picked.
const GnoSwap = lazy(() => import('../../components/GnoSwap').then((m) => ({ default: m.GnoSwap })))

export default function Swap() {
  return (
    <>
      <PageHead title="Swap">Swap between the tokens in your wallet, or pick a token on another chain to move your money there.</PageHead>
      <ServiceNotice needs={['stellar', 'swaps', 'circle']} />
      <StellarGate>
        <StellarSwap />
      </StellarGate>
    </>
  )
}

/** Token logos: the asset's own colours, as a round badge. */
const TOKEN_TONE: Record<string, string> = {
  XLM: 'bg-fg text-ink',
  USDC: 'bg-acid text-on-acid',
  USDT: 'bg-[#26a17b] text-white',
  ETH: 'bg-[#627eea] text-white',
  SOL: 'bg-[#14f195] text-black',
  SUI: 'bg-[#4da2ff] text-white',
  STRK: 'bg-[#ec796b] text-white',
}
export function TokenBadge({ symbol, className }: { symbol: string; className?: string }) {
  if (hasTokenLogo(symbol)) return <TokenLogo symbol={symbol} className={className} />
  return <span className={cx('grid size-8 shrink-0 place-items-center rounded-full font-display text-xs font-bold', TOKEN_TONE[symbol] ?? 'bg-raise text-fg', className)}>{symbol.slice(0, 4)}</span>
}

/** Each coin once, preferring the chain it belongs to (SOL on Solana, not a copy of it elsewhere). ETH is on Base, where the wallet holds it. */
const HOME_CHAIN: Record<string, RegExp> = { SOL: /^sol/i, BTC: /^(btc|bitcoin)/i, ETH: /^base/i, APT: /^apt/i, NEAR: /^near/i, TRX: /^tron/i, BNB: /^(bsc|bnb)/i }
function onePerCoin(list: BridgeDestination[]) {
  const best = new Map<string, BridgeDestination>()
  for (const d of list) if (!best.has(d.symbol) || HOME_CHAIN[d.symbol]?.test(d.chainName)) best.set(d.symbol, d)
  return [...best.values()]
}

const heldKey = (c: HeldCoin) => `${c.network.id}:${c.symbol}`
/** EVM network ids, as 1Click names the same chains. */
const ONECLICK_CHAIN: Record<string, string> = { ethereum: 'eth', base: 'base', monad: 'monad', arbitrum: 'arb', optimism: 'op', polygon: 'pol', avalanche: 'avax' }

/** INJ: the bridge does not reach Injective, so Circle takes USDC there and it is swapped on arrival. */
const INJ: BridgeDestination = { assetId: 'klyro:injective:inj', chain: 'injective', chainName: 'Injective', symbol: 'INJ', decimals: 18 }
/** Whether INJ can be swapped to and from now. */
const injOn = () => crossChain.routes().then((r) => r.routes.some((x) => x.to === 'injective' && x.available && x.swapsTo === 'INJ'), () => false)

interface BtcHeld {
  address: string
  sats: number
  source: ReceiveSource
}
/** The wallet's own Bitcoin, when it has some and the bridge takes it. */
function useBtcHeld(): BtcHeld | null {
  const [held, setHeld] = useState<BtcHeld | null>(null)
  useEffect(() => {
    const wallet = myAddress()
    if (!wallet) return
    let live = true
    Promise.all([btc.get(wallet), receiveCrypto.options()])
      .then(([w, opts]) => {
        const source = opts.available ? opts.sources.find((x) => x.chain === 'btc' && x.symbol === 'BTC') : undefined
        if (live && w.enabled && w.address && w.sats > 0 && source) setHeld({ address: w.address, sats: w.sats, source })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return held
}

/** Coins the EVM wallet holds that the bridge can turn into USDC in Klyro. */
function useHeldCoins(): HeldCoin[] {
  const [held, setHeld] = useState<HeldCoin[]>([])
  useEffect(() => {
    const wallet = myAddress()
    if (!wallet) return
    let live = true
    Promise.all([evmWallet.config(), receiveCrypto.options()])
      .then(async ([cfg, opts]) => {
        if (!cfg.enabled || !cfg.networks?.length || !opts.available) return
        const home = await evmWallet.home(wallet)
        const out: HeldCoin[] = []
        for (const n of cfg.networks) {
          const bal = home.networks.find((x) => x.id === n.id)?.balances ?? {}
          for (const { asset, symbol } of evmCoins(n)) {
            const source = opts.sources.find((x) => x.chain === ONECLICK_CHAIN[n.id] && x.symbol === symbol && sameToken(x, n))
            if (source && Number(bal[symbol] ?? 0) > 0) out.push({ network: n, asset, symbol, balance: bal[symbol]!, source, from: home.address })
          }
        }
        if (live) setHeld(out)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return held
}

/** Pick a token: one in your wallet, or (for what you receive) a token on another chain, which opens the bridge. Search and chain chips narrow the list. */
function TokenSheet({ side, current, tokens, held = [], onHeld, btcHeld, onBtc, onInj, onPick, onOther, onGnot, onClose }: { side: 'pay' | 'receive'; current: Tok | 'GNOT' | string; held?: HeldCoin[]; onHeld?: (c: HeldCoin) => void; btcHeld?: BtcHeld | null; onBtc?: () => void; onInj?: () => void; onGnot: () => void; tokens: Tok[]; onPick: (a: Tok) => void; onOther: (d: BridgeDestination) => void; onClose: () => void }) {
  const [dests, setDests] = useState<BridgeDestination[] | null>(side === 'receive' ? null : [])
  const [inj, setInj] = useState(false)
  useEffect(() => void injOn().then(setInj), [])
  useBackToClose(true, onClose)
  const [q, setQ] = useState('')
  const [chain, setChain] = useState<string | null>(null)
  // Reference prices (CoinGecko), shown beside each token; a token with none shows none, never $0.
  const [ref, setRef] = useState<Record<string, { usd: number }>>({})
  useEffect(() => {
    const ids = [...new Set(tokens.map((t) => COINGECKO[t]).filter(Boolean))]
    if (ids.length) market.prices(ids).then(setRef, () => {})
  }, [tokens])
  useEffect(() => {
    if (side !== 'receive') return
    Promise.all([bridge.options().then((o) => (o.available ? o.destinations : []), () => []), injOn()]).then(([d, on]) => setDests(on ? [...d, INJ] : d))
  }, [side])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const chains = useMemo(() => [...new Map((dests ?? []).map((d) => [d.chain, d.chainName])).entries()], [dests])
  const needle = q.trim().toLowerCase()
  const hit = (...words: string[]) => !needle || words.some((w) => w.toLowerCase().includes(needle))
  const mine = chain ? [] : tokens.filter((t) => hit(t, NAMES[t], HOME_NET[t]))
  // A coin the wallet already holds here (SUI, STRK) is swapped in place; without that account it is still bridged out.
  const listed = (dests ?? []).filter((d) => !(KLYRO_CHAINS.test(d.chainName) && tokens.includes(d.symbol as Tok))).filter((d) => (!chain || d.chain === chain) && hit(d.symbol, d.chainName))
  const others = chain ? listed : onePerCoin(listed.filter((d) => !tokens.includes(d.symbol as Tok)))
  // A token on another chain is bridged to the wallet's own address there, from this page.
  const toSend = (d: BridgeDestination) => onOther(d)
  const row = (key: string, symbol: string, network: string, title: ReactNode, sub: string, on: boolean, go: () => void, away?: boolean) => (
    <li key={key}>
      <button onClick={go} className={cx('flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors hover:bg-raise', on && 'bg-raise')}>
        <TokenLogo symbol={symbol} network={network} className="size-10" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{title}</span>
          <span className="block truncate text-xs text-dim">{sub}</span>
        </span>
        {on ? <Check className="size-4 text-acid-ink" /> : away && <ArrowUpRight className="size-4 text-faint" />}
      </button>
    </li>
  )
  const chip = (key: string | null, label: string, logo?: string) => (
    <button
      key={key ?? 'all'}
      type="button"
      onClick={() => setChain(key)}
      aria-pressed={chain === key}
      className={cx(
        'flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
        chain === key ? 'border-fg bg-fg text-ink' : 'border-line text-dim hover:border-line-strong hover:text-fg',
        logo && 'pl-1',
      )}
    >
      {logo && <NetworkLogo network={logo} className="size-6" />}
      {label}
    </button>
  )
  const empty = mine.length === 0 && others.length === 0 && dests !== null
  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-50 scrim" />
      <motion.div
        role="dialog"
        aria-modal
        aria-label={side === 'pay' ? 'Token to pay with' : 'Token to receive'}
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 24 }}
        drag={matchMedia('(max-width: 639px)').matches ? 'y' : false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.6 }}
        onDragEnd={(_, i) => i.offset.y > 100 && onClose()}
        className="glass glass-thick fixed! inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col overflow-hidden rounded-b-none rounded-t-[28px] sm:inset-x-auto sm:top-[10vh] sm:bottom-auto sm:left-1/2 sm:max-h-[78vh] sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:rounded-[24px]"
      >
        <div className="shrink-0 space-y-3 border-b border-line p-4 pb-3">
          <div className="flex items-center justify-between px-2">
            <h2 className="font-display text-lg font-semibold">{side === 'pay' ? 'You pay' : 'You receive'}</h2>
            <button onClick={onClose} className="grid size-9 place-items-center rounded-full bg-raise" aria-label="Close">
              <X className="size-4" />
            </button>
          </div>
          {side === 'receive' && (
            <>
              <label className="flex h-11 items-center gap-2 rounded-2xl bg-raise px-3 focus-within:ring-2 focus-within:ring-line-strong">
                <Search className="size-4 shrink-0 text-faint" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  autoFocus={!matchMedia('(pointer: coarse)').matches}
                  placeholder="Search a token or chain"
                  aria-label="Search a token or chain"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
                />
                {q && (
                  <button type="button" onClick={() => setQ('')} className="grid size-6 place-items-center rounded-full text-faint hover:text-fg" aria-label="Clear search">
                    <X className="size-3.5" />
                  </button>
                )}
              </label>
              {chains.length > 0 && (
                <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {chip(null, 'All')}
                  {chains.map(([k, name]) => chip(k, name, name))}
                </div>
              )}
            </>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 pb-4">
          {mine.length > 0 && (
            <>
              <p className="px-3 pt-2 pb-1 text-xs font-medium text-faint">In your wallet</p>
              <ul>
                {mine.map((t) => row(t, t, HOME_NET[t], t, `${NAMES[t]} on ${HOME_NET[t]}${ref[COINGECKO[t]!]?.usd ? `, about ${refUsd(ref[COINGECKO[t]!]!.usd)}` : ''}`, current === t, () => onPick(t)))}
                {side === 'pay' &&
                  held
                    .filter((c) => hit(c.symbol, c.network.name))
                    .map((c) => row(heldKey(c), c.symbol, c.network.name, c.symbol, `${+Number(c.balance).toFixed(6)} on ${c.network.name}, to USDC in Klyro`, current === heldKey(c), () => onHeld?.(c)))}
                {side === 'pay' && btcHeld && hit('BTC', 'Bitcoin') && row('BTC', 'BTC', 'Bitcoin', 'BTC', `${btcHeld.sats / 1e8} on Bitcoin, to USDC in Klyro`, current === 'BTC', () => onBtc?.())}
                {side === 'pay' && inj && hit('INJ', 'Injective') && row('INJ', 'INJ', 'Injective', 'INJ', 'From your wallet or any other, to USDC in Klyro', current === 'INJ', () => onInj?.())}
                {side === 'pay' && row('GNOT', 'GNOT', 'Gno', 'GNOT', 'Gno.land, to USDC on Solana', current === 'GNOT', onGnot)}
              </ul>
            </>
          )}
          {side === 'receive' &&
            (dests === null ? (
              <div className="space-y-2 px-3 pt-4">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : (dests ?? []).length === 0 ? (
              <p className="px-3 py-4 text-sm text-dim">Moving to other chains is not available right now.</p>
            ) : (
              others.length > 0 && (
                <>
                  <p className="px-3 pt-4 pb-1 text-xs font-medium text-faint">{chain ? `On ${chains.find(([k]) => k === chain)?.[1]}` : 'On other chains'}</p>
                  <ul>
                    {others.map((d) =>
                      row(d.assetId, d.symbol, d.chainName, d.symbol, `On ${d.chainName}`, false, () => toSend(d), true),
                    )}
                  </ul>
                </>
              )
            ))}
          {empty && (dests ?? []).length > 0 && <p className="px-3 py-8 text-center text-sm text-dim">Nothing matches “{q.trim()}”.</p>}
        </div>
      </motion.div>
    </>
  )
}

/**
 * What the page was opened for: /app/swap?to=XLM from Send, or a step of My Mix with the coin, its network and the amount.
 * `on` is the network of the coin that is paid, or with `to`, the one the coin goes to.
 */
type Opened = ReturnType<typeof askedSwap>
const HERE = ['XLM', 'USDC', 'SUI']
const startPair = (o: Opened): [Tok, Tok] => {
  if (o.on || !o.from) return o.to === 'XLM' || o.on ? ['USDC', 'XLM'] : ['XLM', 'USDC']
  const to = o.to ?? 'USDC'
  return HERE.includes(o.from) && HERE.includes(to) && o.from !== to ? [o.from as Tok, to as Tok] : ['XLM', 'USDC']
}

/** `onMax`: the balance becomes a button that puts all of it in. */
export function Side({ label, asset, value, balance, dark, onPick, onMax, amount }: { /** What the big number is, to show it in naira. */ amount?: number | string; label: string; asset: string; value: ReactNode; balance?: string; dark?: boolean; onPick?: () => void; onMax?: () => void }) {
  return (
    <div className={cx('rounded-card p-5 sm:p-6', dark ? 'theme-dark bg-panel text-fg' : 'bg-raise')}>
      <div className="flex items-center justify-between gap-3">
        <p className="micro">{label}</p>
        {balance !== undefined &&
          (onMax ? (
            <button type="button" onClick={onMax} className="text-xs text-dim hover:text-fg" aria-label={`Use the most ${asset} you can`}>
              Balance {balance} {asset}, <span className="font-semibold text-acid-ink">Max</span>
            </button>
          ) : (
            <p className="text-xs text-dim">
              Balance {balance} {asset}
            </p>
          ))}
      </div>
      <div className="mt-2 flex items-center gap-3">
        {value}
        <button
          onClick={onPick}
          disabled={!onPick}
          aria-label={onPick ? `${label}: ${asset}. Change token` : `${label}: ${asset}`}
          className="flex h-12 shrink-0 items-center gap-2 rounded-full border border-line bg-panel py-1 pr-3 pl-1.5 font-display font-semibold text-fg shadow-[var(--k-shadow)] transition-colors hover:border-line-strong"
        >
          <TokenBadge symbol={asset} />
          {asset}
          {onPick && <ChevronDown className="size-4 text-dim" />}
        </button>
      </div>
      {amount !== undefined && <Approx amount={amount} symbol={asset} className="mt-1 block text-sm" />}
    </div>
  )
}

/**
 * The wallet's tokens. XLM swaps with USDC on Stellar (Soroswap); STRK and ETH swap with each other
 * and USDC on Starknet (AVNU). One screen: the route follows the pair.
 */
type Tok = 'XLM' | 'USDC' | 'STRK' | 'ETH' | 'SUI'
const KLYRO_CHAINS = /^(stellar|sui|starknet)$/i
/** The network each wallet token lives on, for its logo badge and search. */
/** A reference price for display only. */
const refUsd = (n: number) => (n >= 1 ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : `$${n.toPrecision(3)}`)
const HOME_NET: Record<Tok, string> = { XLM: 'Stellar', USDC: 'Stellar', STRK: 'Starknet', ETH: 'Starknet', SUI: 'Sui' }
const NAMES: Record<Tok, string> = { XLM: 'Stellar Lumens', USDC: 'USD Coin', STRK: 'Starknet', ETH: 'Ether', SUI: 'Sui' }
const onStarknet = (a: Tok, b: Tok) => a === 'STRK' || a === 'ETH' || b === 'STRK' || b === 'ETH'
/** What `a` can be swapped for. */
const partners = (a: Tok, sn: boolean, su: boolean): Tok[] =>
  a === 'XLM' || a === 'SUI' ? ['USDC'] : a === 'USDC' ? ['XLM', ...(su ? (['SUI'] as Tok[]) : []), ...(sn ? (['STRK', 'ETH'] as Tok[]) : [])] : (['USDC', 'STRK', 'ETH'] as Tok[]).filter((x) => x !== a)
interface Quote {
  amountOut: string
  minOut: string
  price: number
  fee: string
  feeBps: number
  network: string
  /** Stellar: the swap's deadline. Starknet: the route to swap with. */
  deadline?: number
  quoteId?: string
}

function StellarSwap() {
  const { byNetwork, reload } = useWalletBalances()
  const snOn = !!useStarknetConfig()?.enabled
  const { home: suiHome, reload: reloadSui } = useSuiHome()
  // Sui swaps run on DeepBook, which Klyro uses on mainnet only.
  const [suiNet, setSuiNet] = useState('')
  useEffect(() => {
    sui.config().then((c) => setSuiNet(c.enabled ? (c.network ?? '') : ''), () => {})
  }, [])
  const suiOn = suiNet === 'mainnet' && !!suiHome?.canSend
  const [suiReview, setSuiReview] = useState<{ from: 'SUI' | 'USDC'; amount: string; minOut: string } | null>(null)
  const [opened] = useState(() => askedSwap(location.search))
  const [from, setFrom] = useState<Tok>(() => startPair(opened)[0])
  const [to, setTo] = useState<Tok>(() => startPair(opened)[1])
  // The market rate from CoinGecko, for comparison only: the quote above is what the swap pays. Null when either price is missing.
  const [marketRate, setMarketRate] = useState<number | null>(null)
  useEffect(() => {
    const a = COINGECKO[from]
    const b = COINGECKO[to]
    setMarketRate(null)
    if (!a || !b) return
    let live = true
    market.prices([a, b]).then((p) => live && setMarketRate(p[a]?.usd && p[b]?.usd ? p[a]!.usd / p[b]!.usd : null), () => {})
    return () => {
      live = false
    }
  }, [from, to])
  const [amount, setAmount] = useState(opened.amount ?? '10')
  const [slip, setSlip] = useState(50)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [turn, setTurn] = useState(0)
  const [nonce, setNonce] = useState(0)
  const [picking, setPicking] = useState<'pay' | 'receive' | null>(null)
  // A token on another chain: bridged to your own address there, right here (not sent from the Send page).
  const [dest, setDest] = useState<{ assetId: string; to: string; chain: string; symbol: string; chainName: string; own: boolean } | null>(null)
  const held = useHeldCoins()
  const [heldOn, setHeldOn] = useState<HeldCoin | null>(null)
  const btcHeld = useBtcHeld()
  const [btcOn, setBtcOn] = useState(false)
  const [gnot, setGnot] = useState(() => new URLSearchParams(location.search).get('from')?.toUpperCase() === 'GNOT')
  const [injIn, setInjIn] = useState(opened.from === 'INJ')
  /** Waiting for the coin the page was opened with: its balance is read from another network first. */
  const [seeking, setSeeking] = useState((!!opened.on && !opened.to && opened.from !== 'INJ') || opened.from === 'BTC')
  useEffect(() => {
    if (!seeking) return
    const coin = held.find((c) => c.network.id === opened.on && c.symbol === opened.from)
    if (coin) (setHeldOn(coin), setSeeking(false))
    if (opened.from === 'BTC' && btcHeld) (setBtcOn(true), setSeeking(false))
  }, [seeking, held, btcHeld, opened])
  useEffect(() => {
    if (!seeking) return
    const t = setTimeout(() => {
      setSeeking(false)
      toast.info(`Your ${opened.from} could not be read`, 'Pick it from the list, or try again in a minute.')
    }, 12_000)
    return () => clearTimeout(t)
  }, [seeking, opened])
  const [makeBtc, setMakeBtc] = useState<BridgeDestination | null>(null)
  const rate = useNgnRate()
  // The bridge's list says which Solana mint the chosen coin is.
  const [mints, setMints] = useState<Record<string, string>>({})
  useEffect(() => {
    if (dest?.chain !== 'sol') return
    bridge.options().then((o) => setMints(Object.fromEntries(o.destinations.flatMap((d) => (d.mint ? [[d.assetId, d.mint]] : [])))), () => {})
  }, [dest?.chain])
  const [crossQuote, setCrossQuote] = useState<{ amountOut: string; minOut: string; timeEstimateSecs: number | null } | null>(null)
  const [suiPay, setSuiPay] = useState<{ order: BridgeOrder; to: string; asset: 'SUI' | 'USDC'; amount: string } | null>(null)
  /** A swap to another chain that was just paid: its steps show until it lands. */
  const [crossing, setCrossing] = useState<BridgeOrder | null>(null)
  // USDC into an EVM network's own coin: Circle to that network, then KyberSwap to your wallet there, with one approval.
  const [oneTap, setOneTap] = useState(() => /^xc_[\w-]+$/.exec(new URLSearchParams(location.search).get('follow') ?? '')?.[0] ?? null)
  const [circleSwap, setCircleSwap] = useState(openCircleSwap)
  /** The network Circle can take it to, and the most it takes; null when that route is off for the coin picked. */
  const [circleTo, setCircleTo] = useState<{ id: string; max: number; by: string } | null>(null)
  /** The Circle route's fees, when that is the route shown. */
  const [viaCircle, setViaCircle] = useState<{ fee: string; total: string } | null>(null)
  useEffect(() => {
    setCircleTo(null)
    const inj = dest?.chain === 'injective'
    if (!dest || (!inj && (!dest.own || !Object.values(ONECLICK_CHAIN).includes(dest.chain)))) return
    let live = true
    crossChain.routes().then((r) => {
      const route = r.routes.find((x) => x.protocol === 'cctp' && x.from === 'stellar' && (inj ? x.to === 'injective' : ONECLICK_CHAIN[x.to] === dest.chain) && x.swapsTo === dest.symbol && x.available)
      if (live && route?.limits) setCircleTo({ id: route.to, max: route.limits.maxUsdc, by: route.swapsBy ?? 'KyberSwap' })
    }, () => {})
    return () => {
      live = false
    }
  }, [dest?.chain, dest?.symbol, dest?.own])
  const mySolana = useMySolana()[0] ?? null
  const myStarknet = (useStarknetState().state as { address?: string } | null)?.address ?? null
  const onOther = async (d: BridgeDestination) => {
    setPicking(null)
    // Only USDC goes to Injective.
    if (d.chain === 'injective') setFrom('USDC')
    const r = await ownAddressFor(d.chain, { solana: mySolana, sui: suiHome?.address, starknet: myStarknet }).catch(() => null)
    if (r === 'needBtc') return setMakeBtc(d)
    if (r) return setDest({ ...r, assetId: d.assetId, symbol: d.symbol, chainName: d.chainName, own: true })
    // No wallet of yours on that chain: the address is typed right here.
    setDest({ to: '', chain: d.chain, assetId: d.assetId, symbol: d.symbol, chainName: d.chainName, own: false })
  }
  // Opened to buy a coin on another network: the same as picking it from the list.
  useEffect(() => {
    if (!opened.on || !opened.to) return
    const d = opened.to === 'INJ' ? injOn().then((on) => (on ? INJ : undefined)) : bridge.options().then((o) => o.destinations.find((x) => x.symbol === opened.to && x.chain === (ONECLICK_CHAIN[opened.on!] ?? opened.on)))
    d.then((x) => (x ? onOther(x) : Promise.reject(new Error('off')))).catch(() => toast.info(`${opened.to} can't be bought right now`, 'Try again later.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])
  // Into a token on another chain, only what is being paid decides which account the swap runs on.
  // Picked before your accounts finished loading: fill your own address in as soon as it is there, so nothing needs pasting.
  const waiting = !!dest && !dest.own && !dest.to
  useEffect(() => {
    if (!waiting || !dest) return
    let live = true
    ownAddressFor(dest.chain, { solana: mySolana, sui: suiHome?.address, starknet: myStarknet }).then((r) => {
      if (live && r && r !== 'needBtc') setDest((d) => (d && !d.to ? { ...d, to: r.to, own: true } : d))
    }, () => {})
    return () => {
      live = false
    }
  }, [waiting, dest?.chain, mySolana, suiHome?.address, myStarknet])
  // Buying SUI, STRK or ETH with the dollars you hold on Stellar: those coins live on another chain, so that is a bridge to your own
  // account there. A swap in place only makes sense when the USDC is already on that chain's account, so it uses the larger balance.
  const stellarUsdc = Number(byNetwork.stellar?.USDC ?? 0)
  const targetUsdc = Number((to === 'SUI' ? suiHome?.balances.USDC : byNetwork.starknet?.USDC) ?? 0)
  const targetAddr = to === 'SUI' ? suiHome?.address : myStarknet
  useEffect(() => {
    if (dest || from !== 'USDC' || !(to === 'SUI' || to === 'STRK' || to === 'ETH') || !targetAddr || !(stellarUsdc > targetUsdc)) return
    let live = true
    bridge.options().then((o) => {
      const d = o.destinations.find((x) => x.chain === (to === 'SUI' ? 'sui' : 'starknet') && x.symbol === to)
      if (live && d) setDest({ assetId: d.assetId, to: targetAddr, chain: d.chain, symbol: d.symbol, chainName: d.chainName, own: true })
    }, () => {})
    return () => {
      live = false
    }
  }, [dest, from, to, targetAddr, stellarUsdc, targetUsdc])
  const sn = dest ? from === 'STRK' || from === 'ETH' : onStarknet(from, to)
  const su = dest ? from === 'SUI' : from === 'SUI' || to === 'SUI'
  const tokens: Tok[] = ['USDC', 'XLM', ...(suiOn ? (['SUI'] as Tok[]) : []), ...(snOn ? (['STRK', 'ETH'] as Tok[]) : [])]
  // Any change to what is being swapped closes an open Sui review.
  useEffect(() => setSuiReview(null), [from, to, amount, slip])
  /** Choosing the token already on the other side swaps the two; a token that can't pair picks one that can. */
  const pick = (side: 'pay' | 'receive', a: Tok) => {
    setPicking(null)
    if (side === 'receive') setDest(null)
    if (side === 'pay' && dest) {
      if (a !== dest.symbol) return setFrom(a)
      setDest(null)
      return (setFrom(a), setTo('USDC'), setTurn((n) => n + 1))
    }
    if (side === 'pay') {
      if (a === to) return (setFrom(to), setTo(from), setTurn((n) => n + 1))
      setFrom(a)
      if (!partners(a, snOn, suiOn).includes(to)) setTo(partners(a, snOn, suiOn)[0]!)
    } else {
      if (a === from) return (setFrom(to), setTo(from), setTurn((n) => n + 1))
      setTo(a)
      if (!partners(a, snOn, suiOn).includes(from)) setFrom(partners(a, snOn, suiOn)[0]!)
    }
  }
  // SUI has 9 decimals and Starknet tokens 18, so "Max" can carry more places than Stellar's 7.
  const places = su ? 9 : sn ? 18 : 7
  const valid = new RegExp(`^\\d{1,15}(\\.\\d{1,${places}})?$`).test(amount) && Number(amount) > 0

  const getQuote = async (): Promise<Quote> => {
    if (su) {
      const q = await sui.swapQuote(from as 'SUI' | 'USDC', amount, slip)
      return { amountOut: q.amountOut, minOut: q.minOut, price: q.price, fee: q.fee, feeBps: q.feeBps, network: q.network }
    }
    if (!sn) {
      const q = await stellarSwap.quote(from as 'XLM' | 'USDC', to as 'XLM' | 'USDC', amount, slip)
      return { amountOut: q.amountOut, minOut: q.minOut, price: q.price, fee: q.fee, feeBps: q.feeBps, network: q.network, deadline: q.deadline }
    }
    const q = await starknetSwap.quote(myAddress()!, from, to, amount)
    return { amountOut: q.out, minOut: q.minOut, price: Number(q.out) / Number(amount), fee: q.fee?.amount ?? '0', feeBps: 20, network: 'starknet', quoteId: q.quoteId }
  }

  /** An Injective address in its 0x form: `inj1…` is the same account. Null while what is typed is not one. */
  const injTo = dest?.chain === 'injective' ? injectiveAddress(dest.to) : null
  const badInj = dest?.chain === 'injective' && !!dest.to && !injTo
  // Into another chain: the bridge's price as the amount changes (a price only: no order is made).
  useEffect(() => {
    setCrossQuote(null)
    const me = myAddress()
    if (!dest || !dest.to || badInj || !valid || !me) return
    setBusy(true)
    let live = true
    const circle = from === 'USDC' && !su && !sn && Number(amount) >= CIRCLE_SWAP_FROM && Number(amount) <= (circleTo?.max ?? 0) && /^\d+(\.\d{1,6})?$/.test(amount) ? circleTo : null
    const t = setTimeout(() => {
      const byBridge = () => bridge.preview(me, { from: su ? 'sui' : sn ? 'starknet' : 'stellar', asset: from, amount, destAsset: dest.assetId, recipient: dest.to }).then((r) => ({ q: r.preview, circle: null }))
      // Circle is quicker, so it is used unless the bridge gives over 1% more for the same money. With one price missing, the other is used.
      const best = async () => {
        if (dest.chain === 'injective') {
          if (from !== 'USDC') throw new Error('Only USDC can be swapped to INJ. Pick USDC to pay with.')
          if (!circle) throw new Error(circleTo ? `Swap between ${CIRCLE_SWAP_FROM} and ${circleTo.max.toLocaleString()} USDC, with up to 6 decimals.` : 'Checking the route to Injective…')
          const c = await crossChain.swapQuote(circle.id, amount)
          return { q: { amountOut: c.amountOut, minOut: c.minOut, timeEstimateSecs: null }, circle: { fee: c.fee, total: c.total } }
        }
        if (!circle) return byBridge()
        const [b, c] = await Promise.allSettled([byBridge(), crossChain.swapQuote(circle.id, amount)])
        if (c.status === 'rejected' || (b.status === 'fulfilled' && Number(b.value.q.amountOut) / (Number(amount) * 1.003 + 0.09) > (1.01 * Number(c.value.amountOut)) / Number(c.value.total))) return b.status === 'fulfilled' ? b.value : Promise.reject(b.reason)
        return { q: { amountOut: c.value.amountOut, minOut: c.value.minOut, timeEstimateSecs: null }, circle: { fee: c.value.fee, total: c.value.total } }
      }
      best()
        .then((r) => live && (setCrossQuote(r.q), setViaCircle(r.circle), setErr('')))
        .catch((e: Error) => live && (setCrossQuote(null), setErr(e.message)))
        .finally(() => live && setBusy(false))
    }, 500)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [dest, badInj, valid, amount, from, su, sn, nonce, circleTo])
  useEffect(() => {
    if (!valid || dest) return (setQuote(null), setErr(''), setBusy(false))
    setBusy(true)
    const t = setTimeout(() => {
      getQuote()
        .then((q) => (setQuote(q), setErr('')))
        .catch((e: Error) => (setQuote(null), setErr(e.message)))
        .finally(() => setBusy(false))
    }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, from, to, slip, valid, nonce, dest])
  // Prices move: refresh every 15 s.
  useEffect(() => {
    const t = setInterval(() => setNonce((n) => n + 1), 15_000)
    return () => clearInterval(t)
  }, [])

  // What this swap can spend: the token on the account the swap runs on.
  const side = (su ? suiHome?.balances : sn ? byNetwork.starknet : byNetwork.stellar) as Record<string, string> | undefined
  const have = side?.[from]
  // The fee comes out of what you pay, so the whole balance can never be swapped: a little is always kept.
  // Paid from Stellar into another chain, Klyro's bridge fee (0.3% plus a flat amount) is added on top of the amount.
  const bridgeFromStellar = !!dest && !su && !sn
  const maxFor = (h: string) => {
    const base = Number(maxSpend(h, from, sn ? 'starknet' : undefined))
    if (!bridgeFromStellar) return base
    const flat = from === 'USDC' ? (circleTo ? 0.15 : 0.1) : from === 'XLM' ? 1 : 0
    return Math.max(0, Math.floor(((base - flat) / 1.004) * 1e6) / 1e6)
  }
  const most = have !== undefined ? maxFor(have) : undefined
  const over = most !== undefined && (Number(amount) > most || (!!viaCircle && !!crossQuote && Number(viaCircle.total) > Number(have)))
  const keepsFee = over && have !== undefined && Number(amount) <= Number(have)
  /** Never more than the balance: asking for more shows what you have instead. */
  const cap = (v: string) => (have !== undefined && Number(v) > Number(have) ? have : v)
  // The default, a flip or another token can ask for more than you hold: show the most you can swap.
  useEffect(() => {
    if (have !== undefined) setAmount((a) => (Number(a) > Number(have) ? have : a))
  }, [have, from])
  /** The amount received on another chain: four significant digits, never cut off with a dot-dot-dot. */
  const outText = crossQuote ? Number(Number(crossQuote.amountOut).toPrecision(4)).toLocaleString(undefined, { maximumFractionDigits: 8 }) : '0'
  const fmt = (n: number) => (Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 7 : 4 }) : '—')

  /** Into a token on another chain: the bridge's quote, then the payment, all from this page. */
  async function crossGo() {
    if (!dest) return
    const address = myAddress()
    if (!address) return
    setSending(true)
    try {
      const asset = from
      if (viaCircle && circleTo) {
        if (!crossQuote) return
        const recipient = injTo ?? dest.to
        const r = await crossChain.create(address, { to: circleTo.id, recipient, amount, swap: { minOut: crossQuote.minOut } })
        // It must be for that address, for this amount, at the least shown and no dearer than shown (gas moves by a cent or two).
        const { transfer: t } = r
        if (t.recipient.toLowerCase() !== recipient.toLowerCase() || Number(t.amount) !== Number(amount) || t.swap?.asset !== dest.symbol || Number(t.swap.minOut) < Number(crossQuote.minOut) || Number(t.fee) > Number(viaCircle.fee) * 1.25 + 0.05) throw new Error('The transfer does not match this swap. Nothing was signed.')
        toast.info(`About ${outText} ${dest.symbol} on ${dest.chainName}`, `You pay ${r.action.type === 'transfer' ? r.action.amount : viaCircle.total} USDC with the fees. Review the payment next.`)
        const sent = await reviewStellar(r.action, { requestId: r.requestId })
        if (!sent) return
        setOneTap(t.id)
      } else if (sn || su) {
        const q = await bridge.quote(address, { from: su ? 'sui' : 'starknet', asset, amount, destAsset: dest.assetId, recipient: dest.to })
        // What the server asks the wallet to pay must be what was asked for.
        if (!q.pay || q.pay.asset !== asset || q.pay.amount !== amount) throw new Error('The bridge quote does not match this swap. Nothing was signed.')
        if (su) return setSuiPay({ order: q.order, to: q.pay.to, asset: asset as 'SUI' | 'USDC', amount })
        const sent = await reviewStellar({ type: 'transfer', asset, to: q.pay.to, amount }, { network: 'starknet' })
        if (!sent) return
        // Paid already: a failed notice only means the bridge finds the payment itself.
        setCrossing(await bridge.deposit(address, q.order.id, sent.hash).then((r) => r.order, () => q.order))
      } else {
        const q = await bridge.quote(address, { asset, amount, destAsset: dest.assetId, recipient: dest.to })
        toast.info(`About ${q.order.expectedOut} ${q.order.to.symbol} on ${q.order.to.chainName}`, `At least ${q.order.minOut}. Review the payment next.`)
        const sent = await reviewStellar(q.action!, { requestId: q.requestId })
        if (!sent) return
        // Paid already: a failed notice only means the bridge finds the payment itself.
        setCrossing(await bridge.deposit(address, q.order.id, sent.hash).then((r) => r.order, () => q.order))
      }
      reload()
      refreshStarknet()
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
    } finally {
      setSending(false)
    }
  }

  async function go() {
    if (dest) return crossGo()
    if (!quote) return
    setSending(true)
    try {
      // A fresh quote right before signing, so the minimum reflects the current price.
      const q = await getQuote()
      if (su) return setSuiReview({ from: from as 'SUI' | 'USDC', amount, minOut: q.minOut })
      const sent = sn
        ? await reviewStellar({ type: 'swap', from, to, amount, minOut: q.minOut, quoteId: q.quoteId! }, { network: 'starknet' })
        : await reviewStellar({ type: 'swap', from: from as 'XLM' | 'USDC', to: to as 'XLM' | 'USDC', amount, minOut: q.minOut, deadline: q.deadline! })
      if (sent) {
        toast.success('Swap successful', `You swapped ${amount} ${from} to at least ${q.minOut} ${to}`)
        reload()
        refreshStarknet()
      }
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
    } finally {
      setSending(false)
    }
  }
  const sheet = (
    <AnimatePresence>
      {picking && (
        <TokenSheet
          side={picking}
          current={injIn ? 'INJ' : gnot ? 'GNOT' : btcOn ? 'BTC' : heldOn ? heldKey(heldOn) : picking === 'pay' ? from : to}
          tokens={tokens}
          held={held}
          onInj={() => (setPicking(null), setGnot(false), setHeldOn(null), setBtcOn(false), setInjIn(true))}
          onHeld={(c) => (setPicking(null), setInjIn(false), setGnot(false), setBtcOn(false), setHeldOn(c))}
          btcHeld={btcHeld}
          onBtc={() => (setPicking(null), setInjIn(false), setGnot(false), setHeldOn(null), setBtcOn(true))}
          onPick={(a) => (setInjIn(false), setGnot(false), setHeldOn(null), setBtcOn(false), pick(picking, a))}
          onOther={onOther}
          onGnot={() => (setPicking(null), setInjIn(false), setHeldOn(null), setBtcOn(false), setGnot(true))}
          onClose={() => setPicking(null)}
        />
      )}
    </AnimatePresence>
  )
  if (seeking) return <SkeletonPanel />
  if (btcOn && btcHeld)
    return (
      <>
        {sheet}
        <BtcSwap from={btcHeld.address} source={btcHeld.source} start={opened.from === 'BTC' ? opened.amount : ''} onPick={() => setPicking('pay')} onDone={() => setBtcOn(false)} />
      </>
    )
  if (heldOn)
    return (
      <>
        {sheet}
        <HeldSwap key={heldKey(heldOn)} coin={heldOn} start={heldOn.network.id === opened.on && heldOn.symbol === opened.from ? opened.amount : ''} onPick={() => setPicking('pay')} onDone={() => setHeldOn(null)} />
      </>
    )
  if (circleSwap) return <CircleSwap key={circleSwap} id={circleSwap} onDone={() => (setCircleSwap(null), reload())} />
  if (oneTap) return <OneTapSwap key={oneTap} id={oneTap} onDone={() => (setOneTap(null), reload())} />
  if (crossing) return <BridgedOut key={crossing.id} first={crossing} onDone={() => (setCrossing(null), reload())} />
  if (injIn)
    return (
      <>
        {sheet}
        <InjSwap start={opened.from === 'INJ' ? opened.amount : ''} onPick={() => setPicking('pay')} />
      </>
    )
  if (gnot)
    return (
      <>
        {sheet}
        <Suspense fallback={<SkeletonPanel />}>
          <GnoSwap onPick={() => setPicking('pay')} />
        </Suspense>
      </>
    )
  return (
    <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
      {sheet}
      <Panel>
        <div className="p-5 sm:p-7">
          <Side
            label="You pay"
            asset={from}
            amount={amount}
            onPick={() => setPicking('pay')}
            balance={side?.[from]}
            onMax={have !== undefined && maxFor(have) > 0 ? () => setAmount(String(maxFor(have))) : undefined}
            value={
              <BigAmount
                value={amount}
                onChange={(e) => setAmount(cap(e.target.value.replace(/[^\d.]/g, '')))}
                aria-label={`Amount of ${from}`}
              />
            }
          />
          <div className="relative z-10 -my-4 flex justify-center">
            <motion.button
              animate={{ rotate: turn * 180 }}
              transition={{ type: 'spring', stiffness: 260, damping: 18 }}
              whileHover={{ scale: 1.08 }}
              onClick={() => (setFrom(to), setTo(from), setAmount(quote ? String(+Number(quote.amountOut).toFixed(4)) : amount), setTurn((n) => n + 1))}
              className="grid size-12 place-items-center rounded-full border-4 border-panel bg-acid text-on-acid"
              aria-label="Flip tokens"
            >
              <ArrowDownUp className="size-5" />
            </motion.button>
          </div>
          <Side
            dark
            label="You receive"
            asset={dest ? dest.symbol : to}
            amount={dest ? (crossQuote?.amountOut ?? 0) : (quote?.amountOut ?? 0)}
            onPick={() => setPicking('receive')}
            balance={dest ? undefined : side?.[to]}
            value={
              dest ? (
                <span className={cx('min-w-0 flex-1 truncate font-display font-semibold tracking-tight', outText.length > 10 ? 'text-2xl' : outText.length > 6 ? 'text-3xl' : outText.length > 4 ? 'text-4xl' : 'text-6xl', !crossQuote && 'text-faint')}>
                  {busy && !crossQuote ? <Skeleton className="inline-block h-12 w-40 align-middle" /> : outText}
                </span>
              ) : (
              <span className={cx('min-w-0 flex-1 truncate font-display text-6xl font-semibold tracking-tight', !quote && 'text-faint')}>
                <AnimatePresence mode="popLayout">
                  <motion.span key={quote?.amountOut ?? 'none'} initial={{ y: 20, opacity: 0, filter: 'blur(6px)' }} animate={{ y: 0, opacity: 1, filter: 'blur(0px)' }} exit={{ y: -20, opacity: 0 }} className="inline-block">
                    {busy && !quote ? <Skeleton className="inline-block h-12 w-40 align-middle" /> : quote ? fmt(Number(quote.amountOut)) : '0'}
                  </motion.span>
                </AnimatePresence>
              </span>
              )
            }
          />
          {dest && mints[dest.assetId] && crossQuote && rate && Number(crossQuote.amountOut) > 0 && (
            <div className="-mx-5 mt-4">
              <SellCheckCard key={dest.assetId} token={{ mint: mints[dest.assetId]!, amount: Number(crossQuote.amountOut), symbol: dest.symbol }} money={(n) => fmtNgn(n * rate)} what="if you sold what you receive straight back" />
            </div>
          )}
          {dest && !dest.own && (
            <label className="mt-4 block">
              <span className="text-sm text-dim">{dest.symbol} goes to</span>
              <input
                value={dest.to}
                onChange={(e) => setDest({ ...dest, to: e.target.value.trim() })}
                placeholder={dest.chain === 'injective' ? 'inj1… or 0x…' : `Paste a ${dest.chainName} address`}
                aria-label={`Address on ${dest.chainName}`}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="mt-1.5 h-12 w-full rounded-xl border border-line bg-raise px-3.5 text-sm outline-none focus:border-line-strong"
              />
            </label>
          )}
          {badInj && <p className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">That is not an Injective address. It starts with inj1, or is 0x and 40 characters. Check it for a typing mistake.</p>}
          {err && <p className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{err}</p>}
          {over && <p className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{keepsFee ? `Keep a little ${from} for the fee: swap at most ${most} ${from}.` : `You have ${have} ${from}.`}</p>}
          <Button variant="primary" disabled={sending} why={!(Number(amount) > 0) ? 'Enter an amount.' : over ? (keepsFee ? `Keep a little ${from} for the fee: swap at most ${most}.` : `You have ${have} ${from}.`) : dest && (!dest.to || badInj) ? `Paste a ${dest.chainName} address.` : dest ? (crossQuote ? null : err || 'Getting a price…') : !quote ? err || 'Getting a price…' : null} onClick={go} className="mt-6 h-13 w-full text-base">
            {sending ? <Busy>Working…</Busy> : 'Review swap'}
          </Button>
          {dest && !dest.own && (
            <p className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-xs leading-relaxed text-warn">
              Klyro has no account of yours on {dest.chainName}, so this goes to the address you paste. Use a wallet you control on {dest.chainName}. An exchange deposit address that needs a memo or tag will lose the money, and a wrong address can't be undone.
            </p>
          )}
          {makeBtc && (
            <div className="mt-4">
              <MakeBitcoin
                onBack={() => setMakeBtc(null)}
                onDone={(a) => {
                  setDest({ to: a, chain: 'btc', assetId: makeBtc.assetId, symbol: makeBtc.symbol, chainName: makeBtc.chainName, own: true })
                  setMakeBtc(null)
                }}
              />
            </div>
          )}
          {suiPay && (
            <div className="mt-4">
              <SuiSend
                to={suiPay.to}
                asset={suiPay.asset}
                amount={suiPay.amount}
                onCancel={() => setSuiPay(null)}
                onSent={async (r) => {
                  const a = myAddress()
                  if (a) setCrossing(await bridge.deposit(a, suiPay.order.id, r.digest).then((d) => d.order, () => suiPay.order))
                  setSuiPay(null)
                  reloadSui()
                  reload()
                }}
              />
            </div>
          )}
          {suiReview && (
            <div className="mt-4">
              <SuiSend
                swap={{ minOut: suiReview.minOut }}
                to=""
                asset={suiReview.from}
                amount={suiReview.amount}
                onCancel={() => setSuiReview(null)}
                onSent={() => {
                  setSuiReview(null)
                  reloadSui()
                  reload()
                }}
              />
            </div>
          )}
          <p className="mt-3 text-center text-xs text-dim">Your fingerprint or face signs. Your limits, lock and allowlist apply, and the network fee is a small amount taken in the token you pay.</p>
        </div>
      </Panel>
      <Panel label="Quote">
        <dl className="divide-y divide-line">
          {(dest
            ? [
                ['Rate', crossQuote && Number(amount) > 0 ? `1 ${from} = ${Number((Number(crossQuote.amountOut) / Number(amount)).toPrecision(4)).toLocaleString(undefined, { maximumFractionDigits: 8 })} ${dest.symbol}` : '—'],
                ['Minimum received', crossQuote ? `${Number(Number(crossQuote.minOut).toPrecision(4)).toLocaleString(undefined, { maximumFractionDigits: 8 })} ${dest.symbol}` : '—'],
                ['Route', viaCircle ? `USDC → Circle → ${circleTo?.by ?? 'KyberSwap'} → ${dest.symbol} on ${dest.chainName}` : `${from} → bridge → ${dest.symbol} on ${dest.chainName}`],
                ['Arrives in', viaCircle ? 'Usually one to three minutes' : `Usually ${bridgeWait(dest.chain)}`],
                ...(viaCircle ? [['Fees', `${viaCircle.fee} USDC, network fees included`], ['You pay in all', `${viaCircle.total} USDC`], ['If it can’t be done', 'Everything you paid comes back to this balance']] : [['Network fee', 'Included in the price above']]),
              ]
            : [
                ['Rate', quote ? `1 ${from} = ${fmt(quote.price)} ${to}` : '—'],
                ['Market rate', marketRate === null ? 'Not available' : `1 ${from} = ${fmt(marketRate)} ${to}${quote && marketRate > 0 ? `, your quote is ${(((quote.price - marketRate) / marketRate) * 100).toFixed(2)}% ${quote.price >= marketRate ? 'above' : 'below'}` : ''}`],
                ['Minimum received', quote ? `${quote.minOut} ${to}` : '—'],
                ['Route', `${from} → swap pool → ${to}`],
                ['Klyro fee', quote ? `${quote.fee} ${from} (${quote.feeBps / 100}%)` : '—'],
                ['Network fee', 'Taken in the token you pay'],
              ]
          ).map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5">
              <dt className="text-dim">{k}</dt>
              <dd className="text-right font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        <div className={cx('flex items-center justify-between gap-4 border-t border-line px-5 py-3.5', (sn || dest) && 'hidden')}>
          <span className="text-dim">Slippage</span>
          <Segmented value={slip} onChange={setSlip} options={[{ value: 50, label: '0.5%' }, { value: 100, label: '1%' }, { value: 300, label: '3%' }]} />
        </div>
      </Panel>
    </div>
  )
}

