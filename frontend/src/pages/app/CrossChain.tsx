/**
 * Cross-chain pieces: SendFlow (used by Send for an address on another chain) and ReceiveFlow
 * (used by Receive). The old /app/cross-chain page redirects to those.
 *
 * The money can come from any account the wallet holds: Stellar, Sui, Solana, Starknet, Base, Monad or Ethereum. When it is already on the
 * network it is going to, it is sent straight there. Otherwise sending picks the route itself: USDC to a chain Circle's CCTP reaches goes through CCTP (burned on
 * Stellar, Circle's own USDC minted there); every other token or chain goes through the NEAR Intents
 * bridge. Bringing in (BTC, USDT, USDC, MON from elsewhere) always arrives as USDC on Stellar.
 */
import { ServiceNotice } from '../../components/ServiceNotice'
import { PayingFrom, SendInParts, TheyReceive } from '../../components/SendCard'
import { DOLLARS, reach, usePick, type Source } from '../../lib/pickSource'
import { AmountPad, Money, useMoney } from '../../components/Money'
import { useMySolana } from '../../lib/solanaWallet'
import { useEffect, useMemo, useState } from 'react'
import { cleanAddress } from '../../lib/bytes'
import { evmFromInj } from '../../lib/injective'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ShoppingCart, TriangleAlert, Wallet } from 'lucide-react'
import { bridgeWait } from '../../lib/wait'
import { reviewStellar } from '../../components/StellarReview'
import { FirstChainCheck, markSentTo, sentTo } from '../../components/FirstChain'
import { useStellarState, usePrivate } from '../../components/StellarGate'
import { Button, CopyText, Field, Panel, Skeleton, cx } from '../../components/ui'
import { QrCode } from '../../components/QrCode'
import { Select } from '../../components/Select'
import { toast } from '../../components/Toast'
import { SuiSend, useSuiHome, type SuiAsset } from '../../components/SuiSend'
import { useStarknetState } from '../../components/StarknetState'
import { EvmPay } from '../../components/EvmPay'
import { SOL_PAY_COST, SolPay, useSolWallet } from '../../components/SolPay'
import { parseSolAddress, type SolAsset } from '../../lib/solTx'
import type { SolOrigin } from '../../lib/stellar'
import { SuccessScreen } from '../../components/SuccessScreen'
import { maxSpend } from '../../lib/max'
import { identify, NETWORK_NAME } from '../../lib/identify'
import { useWorth } from '../../lib/worth'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { ids, rememberId } from '../../lib/ids'
import { useStore } from '../../lib/store'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import {
  bridge,
  crossChain,
  evmAssetOf,
  evmCoins,
  evmWallet,
  myAddress,
  receiveCrypto,
  short,
  type BridgeDestination,
  type BridgeOrigin, type EvmOrigin,
  type CrossChainRoute,
  type EvmAsset,
  type EvmNetwork,
  type ReceiveOrder,
  type ReceiveSource,
  type ReceiveStatus,
} from '../../lib/stellar'
import { Busy, Spin } from '../../components/Spin'

const NAME: Record<string, string> = { stellar: 'Stellar', base: 'Base', monad: 'Monad', ethereum: 'Ethereum', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', avalanche: 'Avalanche', unichain: 'Unichain', linea: 'Linea', sonic: 'Sonic', injective: 'Injective', bsc: 'BNB Chain', btc: 'Bitcoin', tron: 'Tron', ton: 'TON', aptos: 'Aptos', sol: 'Solana', sui: 'Sui', starknet: 'Starknet' }
/** The bridge names some chains differently from CCTP: one id per chain on this page. */
const CHAIN_ID: Record<string, string> = { eth: 'ethereum', arb: 'arbitrum', op: 'optimism', pol: 'polygon', avax: 'avalanche' }
const chainOf = (bridgeChain: string) => CHAIN_ID[bridgeChain] ?? bridgeChain
const nameOf = (chain: string, fallback?: string) => NAME[chain] ?? fallback ?? chain
/** An account money can leave from: Stellar, Sui, Starknet, or the wallet's own account on an EVM network. */
type EvmChainId = 'base' | 'monad' | 'ethereum' | 'arbitrum' | 'optimism' | 'injective'
type OriginChain = BridgeOrigin['chain'] | EvmChainId | SolOrigin
const ORIGIN_NAME: Record<OriginChain, string> = { stellar: 'Stellar', sui: 'Sui', starknet: 'Starknet', base: 'Base', monad: 'Monad', ethereum: 'Ethereum', arbitrum: 'Arbitrum', optimism: 'Optimism', injective: 'Injective', sol: 'Solana' }
/** Coins here can only be sent on their own network. */
const STAYS = ['ethereum', 'injective']
const PLACEHOLDER: Record<string, string> = { sol: 'Solana address', btc: 'bc1… or 1… / 3…', tron: 'T…', ton: 'UQ… or EQ…', sui: '0x… (64 hex)', aptos: '0x…', injective: 'inj1… or 0x…' }
/** Tells the activity list (and the balance) that something was just sent or ordered. */
const CHANGED = 'klyro:cross-chain-changed'
const changed = () => window.dispatchEvent(new Event(CHANGED))


/** Sending to another chain is part of Send now; receiving from one is on Receive. Old links land there. */
export default function CrossChainPage() {
  const [params] = useSearchParams()
  if (params.get('dir') === 'in') return <Navigate to="/app/receive" replace />
  const q = new URLSearchParams()
  for (const k of ['to', 'chain', 'bridge']) {
    const v = params.get(k)
    if (v) q.set(k, v)
  }
  return <Navigate to={`/app/pay${q.size ? `?${q}` : ''}`} replace />
}

/* ------------------------------------------------------------------ send out */

/** Someone paid by their Klyro ID on another network. */
export type Payee = { id: string; name: string; wallet: string; networkId: string; network: string; assets: string[]; tokens?: Record<string, string> }
/** What the bridge delivers is a coin their wallet shows. Optimism has two called USDT, and only one is in a Klyro wallet. */
const theyHold = (p: Payee, t: { symbol: string; token?: string }) => p.assets.includes(t.symbol) && (t.symbol !== 'USDT' || (!!t.token && t.token.toLowerCase() === p.tokens?.USDT?.toLowerCase()))
type Dest = { chain: string; name: string; tokens: { symbol: string; cctp: boolean; assetId: string | null; token?: string; /** Reached only by Circle and a swap on arrival (INJ). */ swap?: boolean }[] }

/** Every chain the account can send to, each with the tokens it can receive there and how. */
function destinations(cctp: CrossChainRoute[], bridged: BridgeDestination[]): Dest[] {
  const by = new Map<string, Dest>()
  const get = (chain: string, name: string) => by.get(chain) ?? (by.set(chain, { chain, name, tokens: [] }), by.get(chain)!)
  for (const r of cctp) if (r.available) get(r.to, nameOf(r.to)).tokens.push({ symbol: 'USDC', cctp: true, assetId: null })
  for (const b of bridged) {
    const d = get(chainOf(b.chain), nameOf(chainOf(b.chain), b.chainName))
    const t = d.tokens.find((x) => x.symbol === b.symbol)
    if (t) t.assetId ??= b.assetId
    else d.tokens.push({ symbol: b.symbol, cctp: false, assetId: b.assetId, token: b.token })
  }
  // A coin the bridge does not reach, but USDC sent by Circle can become there.
  for (const r of cctp) {
    const d = r.available && r.swapsTo ? by.get(r.to) : undefined
    if (d && !d.tokens.some((t) => t.symbol === r.swapsTo)) d.tokens.push({ symbol: r.swapsTo!, cctp: false, assetId: null, swap: true })
  }
  // Circle's chains first (cheapest for dollars), then by name.
  return [...by.values()].sort((a, b) => Number(b.tokens.some((t) => t.cctp)) - Number(a.tokens.some((t) => t.cctp)) || a.name.localeCompare(b.name))
}

/** Whether `address` can belong to `chain` (by format alone). EVM chains share 0x + 40 hex. */
function fits(chain: string, address: string) {
  const a = address.trim()
  if (!a) return true
  const re: Record<string, RegExp> = { sol: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, btc: /^(bc1|BC1|[13])[0-9A-Za-z]{20,90}$/, tron: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, ton: /^(UQ|EQ)[\w-]{46}$/, sui: /^0x[0-9a-fA-F]{64}$/, aptos: /^0x[0-9a-fA-F]{1,64}$/, starknet: /^0x[0-9a-fA-F]{1,64}$/, stellar: /^[GCM][A-Z2-7]{55,68}$/ }
  // A Starknet address is below 2^251: written with all 64 digits it starts 00 to 07.
  if (chain === 'starknet' && a.length === 66 && !/^0x0[0-7]/i.test(a)) return false
  if (chain === 'injective' && evmFromInj(a)) return true
  return (re[chain] ?? /^0x[0-9a-fA-F]{40}$/).test(a)
}

/**
 * Send from the wallet's Stellar dollars or XLM to an address on another chain. The route (Circle's
 * CCTP or the swap network) is picked here; the payer only sees network, amount and Send.
 * `to`, `chain` and `bridge` (a bridge asset id) come from Send or Swap.
 * `payee`: a Klyro ID, whose address was looked up for this one network. The network and address are then fixed, and
 * only the tokens that wallet holds there are offered.
 */
export function SendFlow({ to: toIn = '', chain: chainIn = '', bridge: bridgeIn = '', payee, onBack, onDirect }: { to?: string; chain?: string; bridge?: string; payee?: Payee; onBack?: () => void; onDirect?: { balance: string; go: () => void } }) {
  const address = myAddress()!
  // The wallet's own accounts on Base, Monad and Ethereum: one address on all of them.
  const [evmNets, setEvmNets] = useState<EvmNetwork[]>([])
  useEffect(() => {
    evmWallet.config().then((c) => setEvmNets(c.enabled ? (c.networks ?? []) : []), () => {})
  }, [])
  const evmHome = usePrivate((a) => evmWallet.home(a))
  const mine = evmHome.data?.address ?? null
  const evmHeld = (id: string) => evmHome.data?.networks.find((n) => n.id === id)?.balances
  const worth = useWorth({ USDC: 1, USDT: 1, XLM: 1, ETH: 1, MON: 1, SUI: 1, INJ: 1, SOL: 1 })
  const usdOf = (symbol: string, n: number) => n * (worth.rows.find((r) => r.symbol === symbol)?.price ?? 0)
  const { state: wallet } = useStellarState()
  const [cctp, setCctp] = useState<CrossChainRoute[] | null>(null)
  const [bridged, setBridged] = useState<{ available: boolean; reason?: string; origins?: BridgeOrigin[]; evmOrigins?: { chain: string; assets: string[] }[]; destinations: BridgeDestination[] } | null>(null)
  // The first send from this device to a chain asks for one more look first.
  const [askFirst, setAskFirst] = useState(false)
  // Where the money comes from: a token in one of the wallet's own accounts (Stellar, Sui, Starknet).
  const suiState = useSuiHome().home
  const snState = useStarknetState().state
  // Until one is picked, it is what the wallet already holds on the network the money is going to, else dollars on Stellar.
  const [srcPicked, setSrc] = useState<{ chain: OriginChain; asset: string } | null>(null)
  // Paying the bridge from Sui: the Sui review sheet, then the deposit is reported.
  const [suiPay, setSuiPay] = useState<{ id: string; to: string; asset: SuiAsset; amount: string; forWhom?: string } | null>(null)
  // Paying from Base, Monad or Ethereum: that network's own review. `order` when it goes through the bridge.
  const [evmPay, setEvmPay] = useState<{ network: EvmNetwork; to: string; asset: EvmAsset; amount: string; forWhom?: string; order?: string } | null>(null)
  // Just sent from an account on another network. `way`: still travelling, or not confirmed yet.
  const [won, setWon] = useState<{ way: boolean; amount: string; asset: string; from: string; to: string; url?: string } | null>(null)
  // Handed over from Pay (?chain=sui&to=0x…): the network and recipient, already chosen.
  const [picked, setChain] = useState(chainIn)
  const [token, setToken] = useState(() => '')
  const [amount, setAmount] = useState('')
  const [to, setTo] = useState(() => cleanAddress(toIn))
  const mySolana = useMySolana()[0] ?? null
  // The wallet's own Solana account, which can pay. `mySolana` may be one that is only watched.
  const solana = useSolWallet()
  const solHeld = Object.fromEntries(solana.coins.map((c) => [c.asset, c.balance]))
  const [solPay, setSolPay] = useState<{ id: string; to: string; asset: SolAsset; amount: string; forWhom?: string } | null>(null)
  const savedContacts = useStore((s) => s.contacts)
  const [busy, setBusy] = useState(false)
  // The destination's gas in USDC (CCTP only); null while loading, an Error when it can't be quoted.
  const [gas, setGas] = useState<string | null | Error>(null)

  useEffect(() => {
    crossChain.routes().then((r) => setCctp(r.routes.filter((x) => x.protocol === 'cctp' && x.from === 'stellar')), () => setCctp([]))
    bridge.options().then(setBridged, () => setBridged({ available: false, reason: 'The bridge is not answering.', destinations: [] }))
  }, [])
  // Set when an address for another network was pasted here: the network followed it.
  const [followed, setFollowed] = useState(false)
  const only = followed ? '' : toIn
  // Only the networks this address can be on: a payment on the wrong network is lost.
  const dests = useMemo(() => (cctp && bridged ? destinations(cctp, bridged.available ? bridged.destinations : []).filter((d) => fits(d.chain, only) && (!payee || d.chain === chainIn)).map((d) => (payee ? { ...d, tokens: d.tokens.filter((t) => theyHold(payee, t)) } : d)).filter((d) => d.tokens.length) : null), [cctp, bridged, only, chainIn, payee])
  // Until one is picked: what Swap handed over (?bridge=<assetId>), else Base, else the first chain.
  const handed = bridged?.destinations.find((b) => b.assetId === bridgeIn && fits(chainOf(b.chain), only))
  // An 0x address is good on every EVM network, so with none named it starts on the one where this wallet holds the most.
  const heldMost = evmNets
    .filter((n) => dests?.some((d) => d.chain === n.id))
    .map((n) => ({ id: n.id, usd: evmCoins(n).reduce((sum, c) => sum + usdOf(c.symbol, Number(evmHeld(n.id)?.[c.symbol] ?? 0)), 0) }))
    .sort((a, b) => b.usd - a.usd)[0]
  const chain = (dests?.some((d) => d.chain === picked) ? picked : '') || (handed ? chainOf(handed.chain) : heldMost && heldMost.usd >= 0.05 ? heldMost.id : (dests?.find((d) => d.chain === 'base')?.chain ?? dests?.[0]?.chain ?? ''))
  // Reached by Circle alone (Injective): only dollars on Stellar, or coins already there, can go there.
  const circleOnly = !!dests?.find((d) => d.chain === chain)?.tokens.every((t) => !t.assetId)
  // What the wallet holds on that network, dearest first.
  const evmHere = evmNets.find((n) => n.id === chain)
  const here = (evmHere ? evmCoins(evmHere).map(({ symbol: a }) => ({ chain: chain as OriginChain, asset: a, n: Number(evmHeld(chain)?.[a] ?? 0) })) : chain === 'sui' && suiState?.canSend ? ['USDC', 'SUI'].map((a) => ({ chain: 'sui' as const, asset: a, n: Number(suiState.balances[a] ?? 0) })) : chain === 'sol' && solana.ready ? solana.coins.map((c) => ({ chain: 'sol' as const, asset: c.asset as string, n: Number(c.balance) })) : [])
    .filter((x) => x.n > 0 && usdOf(x.asset, x.n) >= 0.05 && (!payee || payee.assets.includes(x.asset)))
    .sort((a, b) => usdOf(b.asset, b.n) - usdOf(a.asset, a.n))[0]
  // The account's own wallet on this chain, when Klyro holds one.
  const own = evmHere ? mine : chain === 'sui' ? (suiState?.address ?? null) : chain === 'sol' ? (solana.address ?? mySolana) : null
  const balances: Record<OriginChain, Record<string, string> | undefined> = { stellar: wallet?.balances, sui: suiState?.balances, starknet: snState?.balances, base: evmHeld('base'), monad: evmHeld('monad'), ethereum: evmHeld('ethereum'), arbitrum: evmHeld('arbitrum'), optimism: evmHeld('optimism'), injective: evmHeld('injective'), sol: solana.address ? solHeld : undefined }
  // Every coin the wallet can pay this with: any the bridge takes, and any already on the network it is going to.
  const bridges = [...(bridged?.origins ?? [{ chain: 'stellar', assets: ['USDC', 'XLM'] }]), ...(bridged?.evmOrigins ?? [])] as { chain: OriginChain; assets: string[] }[]
  const sources = [
    ...(evmHere ? [{ chain: chain as OriginChain, assets: evmCoins(evmHere).map((c) => c.symbol) }] : chain === 'sui' && suiState?.canSend ? [{ chain: 'sui' as OriginChain, assets: ['USDC', 'SUI'] }] : chain === 'sol' && solana.address ? [{ chain: 'sol' as OriginChain, assets: ['USDC', 'USDT', 'SOL'] }] : []),
    ...(circleOnly ? [{ chain: 'stellar' as OriginChain, assets: ['USDC'] }] : bridges.filter((o) => o.chain !== chain)),
  ]
    .flatMap((o) => o.assets.map((a: string) => ({ chain: o.chain, asset: a, balance: Number(balances[o.chain]?.[a] ?? 0) })))
    .filter((x) => (x.chain === 'stellar' || x.balance > 0) && (x.chain !== chain || !payee || payee.assets.includes(x.asset)))
  // Until a coin is picked by hand, Klyro picks which dollars pay, unless the other coin already there is worth more than all of them.
  const dest = dests?.find((d) => d.chain === chain)
  const want = token || (handed && !picked ? handed.symbol : 'USDC')
  const aim = dest?.tokens.find((t) => t.symbol === want) ?? dest?.tokens[0]
  const circle = cctp?.find((r) => r.to === chain)
  const toSelf = !!own && (chain === 'injective' ? (evmFromInj(to) ?? to.trim()) : to.trim()).toLowerCase() === own.toLowerCase()
  const purses: (Source & { chain: OriginChain })[] = sources
    // Solana only where this device can sign there and there is SOL for its fee.
    .filter((x) => DOLLARS.includes(x.asset) && x.balance > 0 && (x.chain !== 'sol' || solana.ready))
    .flatMap((x): (Source & { chain: OriginChain })[] => {
      const p = { key: `${x.chain}-${x.asset}`, chain: x.chain, asset: x.asset, balance: x.balance }
      const left = Number(maxSpend(String(x.balance), x.asset, x.chain))
      if (x.chain === chain) {
        // Theirs to choose: a coin picked under They receive is never swapped for another.
        if (toSelf || (x.asset !== want && token)) return []
        return [{ ...p, most: left, way: x.asset === want ? 'here' : 'swapped' }]
      }
      const byCircle = x.chain === 'stellar' && x.asset === 'USDC' && !!aim && (aim.cctp || !!aim.swap)
      if (!byCircle && !aim?.assetId) return []
      // The fee goes on top on Stellar and Sui, so the last of the balance can't be sent.
      const fees = byCircle ? (circle?.fees.flatUsdc ?? 0) + (typeof gas === 'string' ? Number(gas) : 0) : 0
      const top = byCircle ? 1 + (circle?.fees.klyroBps ?? 0) / 10_000 : x.chain === 'stellar' || x.chain === 'sui' ? 1.005 : 1
      const most = Math.floor(((byCircle ? x.balance - 0.01 - fees : left) / top) * 1e6) / 1e6
      return [{ ...p, most: Math.max(0, byCircle && circle?.limits ? Math.min(most, circle.limits.maxUsdc) : most), min: byCircle ? circle?.limits?.minUsdc : undefined, way: x.chain === 'stellar' ? 'stellar' : 'far' }]
    })
  const dollars = reach(purses)
  const keep = srcPicked && (srcPicked.chain === chain || (circleOnly ? srcPicked.chain === 'stellar' && srcPicked.asset === 'USDC' : !STAYS.includes(srcPicked.chain))) ? srcPicked : null
  const auto = !keep && dollars.most > 0 && !(here && !bridgeIn && !DOLLARS.includes(here.asset) && usdOf(here.asset, here.n) > dollars.total)
  // What arrives, priced as the amount is typed. The bridge wants an address to price for: theirs, else this wallet's own there.
  const pricedFor = fits(chain, to) && to.trim() ? to.trim() : evmHere ? (mine ?? '') : ''
  /** What they get for each coin that leaves, every fee counted. */
  const rate = async (s: Source, amount: string) => {
    const n = Number(amount)
    const from = purses.find((p) => p.key === s.key)!.chain
    if (from === 'stellar' && s.asset === 'USDC' && aim?.swap) {
      const q = await crossChain.swapQuote(chain, amount)
      return Number(q.minOut) / Number(q.total)
    }
    if (from === 'stellar' && s.asset === 'USDC' && aim?.cctp) {
      const net = typeof gas === 'string' ? gas : (await crossChain.fee(chain)).networkFee
      return n / (n * (1 + (circle?.fees.klyroBps ?? 0) / 10_000) + (circle?.fees.flatUsdc ?? 0) + Number(net))
    }
    const { preview } = await bridge.preview(address, { from: from as BridgeOrigin['chain'] | EvmOrigin | SolOrigin, asset: s.asset, amount, destAsset: aim!.assetId!, recipient: pricedFor })
    return Number(preview.minOut) / (n * (from === 'stellar' || from === 'sui' ? 1.003 : 1) + (from === 'sol' ? usdOf('SOL', SOL_PAY_COST) : 0))
  }
  const pick = usePick(auto ? purses : [], /^\d{1,9}(\.\d{1,6})?$/.test(amount) ? amount : '', `${chain}|${want}|${pricedFor}`, pricedFor ? rate : null)
  // Nothing covers it: the largest stays on show, and the form says how much one payment can send.
  const purse = auto ? (purses.find((p) => p.key === pick.source?.key) ?? [...purses].sort((a, b) => b.most - a.most)[0]) : undefined
  const src: { chain: OriginChain; asset: string } = keep ?? purse ?? (here && !bridgeIn ? { chain: here.chain, asset: here.asset } : { chain: 'stellar', asset: 'USDC' })
  const asset = src.asset
  const fromStellar = src.chain === 'stellar'
  const srcNet = evmNets.find((n) => n.id === src.chain)
  /** Already on the network it is going to: sent straight there, in the same coin. */
  const direct = src.chain === chain && (!!srcNet || src.chain === 'sui' || src.chain === 'sol')
  const tok = direct ? { symbol: asset, cctp: false, assetId: null } : aim
  // Circle when it is dollars in and dollars out on a chain CCTP reaches; the bridge otherwise.
  const viaSwap = fromStellar && !!tok && 'swap' in tok && !!tok.swap && asset === 'USDC'
  const viaCctp = viaSwap || (fromStellar && !!tok?.cctp && asset === 'USDC')
  const assetId = viaCctp ? null : (tok?.assetId ?? null)
  const route = viaCctp ? cctp?.find((r) => r.to === chain) : undefined
  // Read for the network, whatever pays: it is part of what sending from Stellar costs there.
  const circleHere = !!dest?.tokens.some((t) => t.cctp || t.swap)
  useEffect(() => {
    if (!circleHere) return
    setGas(null)
    crossChain.fee(chain).then((r) => setGas(r.networkFee), (e) => setGas(e as Error))
  }, [chain, circleHere])
  const money = useMoney(asset, tok?.symbol ?? 'USDC')
  // Into the network's own coin on arrival: its price, the least that arrives, and every fee.
  const [coinPrice, setCoinPrice] = useState<Awaited<ReturnType<typeof crossChain.swapQuote>> | null | Error>(null)
  useEffect(() => {
    setCoinPrice(null)
    if (!viaSwap || !/^\d{1,9}(\.\d{1,6})?$/.test(amount) || Number(amount) < (route?.limits?.minUsdc ?? 1)) return
    let live = true
    const t = setTimeout(() => crossChain.swapQuote(chain, amount).then((q) => live && setCoinPrice(q), (e: Error) => live && setCoinPrice(e)), 500)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [viaSwap, chain, amount, route?.limits?.minUsdc])
  const coinQuote = coinPrice instanceof Error ? null : coinPrice
  const [price, setPrice] = useState<{ amountOut: string; minOut: string; symbol: string } | null | Error>(null)
  const canPrice = !pick.choosing && !direct && !viaCctp && !!assetId && !!pricedFor && /^\d{1,12}(\.\d{1,18})?$/.test(amount) && Number(amount) > 0
  useEffect(() => {
    setPrice(null)
    if (!canPrice) return
    let live = true
    const t = setTimeout(
      () => bridge.preview(address, { from: src.chain as BridgeOrigin['chain'] | EvmOrigin | SolOrigin, asset, amount, destAsset: assetId!, recipient: pricedFor }).then((r) => live && setPrice(r.preview), (e: Error) => live && setPrice(e)),
      500,
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [canPrice, src.chain, asset, amount, assetId, pricedFor, address])

  if (!dests) return <Skeleton className="h-96 w-full rounded-2xl" />
  if (!dests.length)
    return (
      <Panel label="Send to another chain">
        {payee && onBack && (
          <div className="space-y-3 p-5 text-sm">
            <p className="text-dim">Klyro can't send from your balance to {payee.network} right now. Go back and pay {payee.id} on Stellar, or pick another network.</p>
            <Button onClick={onBack}>Back</Button>
          </div>
        )}
        <p className={cx('p-5 text-sm text-dim', payee && 'hidden')}>{(chainIn && NAME[chainIn] ? `Sending to ${NAME[chainIn]} is not switched on yet.` : null) ?? bridged?.reason ?? cctp?.[0]?.reason ?? 'Sending to other chains is not switched on yet.'}</p>
      </Panel>
    )

  const name = dest?.name ?? chain
  /** A pasted address picks its own network, when it can only be on one Klyro sends to (any EVM network will do for 0x). */
  const typeTo = (text: string) => {
    const v = cleanAddress(text)
    setTo(v)
    const at = identify(v)?.chains ?? []
    if (!at.length || at.includes(chain)) return
    const evm = at.includes('base')
    if (!evm && at.length > 1) return
    const every = destinations(cctp ?? [], bridged?.available ? bridged.destinations : []).map((d) => d.chain)
    if (!evm && !every.includes(at[0]!)) return
    setFollowed(true)
    setToken('')
    setSrc(null)
    setChain(evm ? '' : at[0]!)
  }
  const contact = savedContacts.find((c) => c.chain !== 'stellar' && c.address.toLowerCase() === to.trim().toLowerCase())
  const evmChain = viaCctp || /^0x/.test(PLACEHOLDER[chain] ?? '0x')
  // An inj1… address is the same account as an 0x one: what is sent to, and shown on the review, is the 0x form.
  const injTo = chain === 'injective' ? evmFromInj(to) : null
  const mineThere = toSelf
  const limits = route?.limits
  const okAmount = viaCctp
    ? /^\d{1,9}(\.\d{1,6})?$/.test(amount) && !!limits && Number(amount) >= limits.minUsdc && Number(amount) <= limits.maxUsdc
    : (src.chain === 'sol' && asset !== 'SOL' ? /^\d{1,12}(\.\d{1,6})?$/ : fromStellar ? /^\d{1,9}(\.\d{1,7})?$/ : srcNet && asset !== srcNet.native ? /^\d{1,12}(\.\d{1,6})?$/ : /^\d{1,12}(\.\d{1,9})?$/).test(amount) && Number(amount) > 0
  const seen = identify(to)
  /** Networks this address belongs to instead, when it is not one of this network's. */
  const elsewhere = seen && !seen.typo && !seen.chains.includes(chain) ? seen.chains : []
  const okTo = seen?.typo ? false : direct ? fits(chain, to) && !!to.trim() && !mineThere : viaCctp ? !!injTo || /^0x[0-9a-fA-F]{40}$/.test(to.trim()) : !!to.trim() && fits(chain, to)
  // As the server computes them: basis points rounded up to 6 decimals, plus the flat fee and gas.
  const flat = route?.fees.flatUsdc ?? 0
  const fee = viaCctp && okAmount && route?.fees.klyroBps != null ? +(Math.ceil(((Number(amount) * route.fees.klyroBps) / 10_000) * 1e6) / 1e6 + flat).toFixed(6) : null
  const gasFee = typeof gas === 'string' ? Number(gas) : null
  const total = viaSwap ? (coinQuote ? Number(coinQuote.total) : null) : fee != null && gasFee != null ? +(Number(amount) + fee + gasFee).toFixed(6) : null
  // What the account holds (null until the wallet has loaded): a send it can't cover is stopped here.
  const have = balances[src.chain] ? Number(balances[src.chain]![asset] ?? 0) : null
  const empty = wallet ? sources.every((x) => !(x.balance > 0)) : false
  const needs = okAmount ? (viaCctp ? total : Number(amount)) : null
  const short_ = have != null && needs != null && needs > have
  // From another network the fee comes out of the same coin: the last bit has to stay.
  const most = !fromStellar && have != null ? Number(maxSpend(String(have), asset, src.chain)) : null
  const tooClose = most != null && needs != null && !short_ && needs > most
  /** Dollars enough in all, on no one network. */
  const inParts = auto && Number(amount) > dollars.most && Number(amount) <= dollars.total
  const ready = okAmount && okTo && !busy && !pick.choosing && !inParts && !short_ && !tooClose && !empty && (direct ? true : viaSwap ? !!coinQuote : viaCctp ? typeof gas === 'string' : !!assetId)

  const send = async () => {
    if (!sentTo(name) && !askFirst) return setAskFirst(true)
    setAskFirst(false)
    setBusy(true)
    try {
      if (payee) {
        // Their address there can change (a new device, a new owner of the ID): send only if it is still this one.
        const now = await ids.resolve(address, payee.name, payee.networkId, tok?.symbol)
        if (now.address.toLowerCase() !== to.trim().toLowerCase()) throw new Error(`${payee.id} has a new ${payee.network} address. Go back and pick ${payee.network} again.`)
      }
      if (direct) {
        if (srcNet) return setEvmPay({ network: srcNet, to: injTo ?? to.trim(), asset: evmAssetOf(srcNet, asset), amount })
        if (src.chain === 'sol') return setSolPay({ id: '', to: to.trim(), asset: asset as SolAsset, amount })
        return setSuiPay({ id: '', to: to.trim(), asset: asset as SuiAsset, amount })
      }
      if (viaCctp) {
        const at = injTo ?? to.trim()
        const r = await crossChain.create(address, { to: chain, recipient: at, amount, ...(coinQuote && viaSwap ? { swap: { minOut: coinQuote.minOut } } : {}) })
        // It must be for them, for this amount, in this coin, at the least shown and no dearer than shown (gas moves by a cent or two).
        const { transfer: t } = r
        if (t.recipient.toLowerCase() !== at.toLowerCase() || Number(t.amount) !== Number(amount) || (viaSwap && (!coinQuote || t.swap?.asset !== tok!.symbol || Number(t.swap.minOut) < Number(coinQuote.minOut) || Number(t.fee) > Number(coinQuote.fee) * 1.25 + 0.05))) throw new Error('The transfer does not match this send. Nothing was signed.')
        if (!(await reviewStellar(r.action, { requestId: r.requestId }))) return
        if (viaSwap) toast.success(`On its way to ${name}`, `About ${+Number(coinQuote!.amountOut).toFixed(4)} ${tok!.symbol}, usually in one to three minutes.`)
        else toast.success(`On its way to ${name}`, `${amount} USDC: burned on Stellar now, arrives on ${name} once confirmed.`)
      } else if (!fromStellar) {
        const q = await bridge.quote(address, { from: src.chain as BridgeOrigin['chain'] | EvmOrigin | SolOrigin, asset, amount, destAsset: assetId!, recipient: to.trim() })
        // What the server asks the wallet to pay must be what was asked for, from this wallet's account.
        if (!q.pay || q.pay.chain !== src.chain || q.pay.asset !== asset || q.pay.amount !== amount) throw new Error('The bridge quote does not match this send. Nothing was signed.')
        const label = `${amount} ${asset} to ${q.order.to.symbol} on ${q.order.to.chainName}`
        const forWhom = `They get about ${q.order.expectedOut} ${q.order.to.symbol} on ${q.order.to.chainName}, at least ${q.order.minOut}, at ${short(to.trim())}.${q.klyroFee && src.chain === 'sui' ? ` Klyro's fee is ${q.klyroFee.amount} ${q.klyroFee.asset} (${q.klyroFee.bps / 100}%), on top.` : ''} If the swap network can't finish, it comes back to your ${ORIGIN_NAME[src.chain]} wallet.`
        if (srcNet) {
          if (!mine || q.pay.from.toLowerCase() !== mine.toLowerCase() || !/^0x[0-9a-fA-F]{40}$/.test(q.pay.to)) throw new Error('The bridge quote does not match this wallet. Nothing was signed.')
          return setEvmPay({ network: srcNet, to: q.pay.to, asset: evmAssetOf(srcNet, asset), amount, order: q.order.id, forWhom })
        }
        if (src.chain === 'sui') return setSuiPay({ id: q.order.id, to: q.pay.to, asset: asset as SuiAsset, amount, forWhom })
        if (src.chain === 'sol') {
          if (!solana.address || q.pay.from !== solana.address || !parseSolAddress(q.pay.to)) throw new Error('The bridge quote does not match this wallet. Nothing was signed.')
          return setSolPay({ id: q.order.id, to: q.pay.to, asset: asset as SolAsset, amount, forWhom })
        }
        const sent = await reviewStellar({ type: 'transfer', asset, to: q.pay.to, amount }, { network: 'starknet' })
        if (!sent) return
        await bridge.deposit(address, q.order.id, sent.hash)
        toast.success('On its way', label)
      } else {
        const q = await bridge.quote(address, { asset, amount, destAsset: assetId!, recipient: to.trim() })
        toast.info(`About ${q.order.expectedOut} ${q.order.to.symbol} on ${q.order.to.chainName}`, `At least ${q.order.minOut}. Review the payment next.`)
        const sent = await reviewStellar(q.action!, { requestId: q.requestId })
        if (!sent) return
        await bridge.deposit(address, q.order.id, sent.hash)
        toast.success('On its way', `${amount} ${asset} to ${q.order.to.symbol} on ${q.order.to.chainName}`)
      }
      markSentTo(name)
      if (payee) rememberId(payee.name, payee.wallet)
      setAmount('')
      changed()
    } catch (e) {
      toast.error('Not sent', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const sentNow = (s: Omit<NonNullable<typeof won>, 'to'>) => {
    setWon({ ...s, to: to.trim() })
    markSentTo(name)
    if (payee) rememberId(payee.name, payee.wallet)
    setAmount('')
    changed()
    evmHome.reload()
  }

  if (won)
    return (
      <SuccessScreen
        verb={won.way ? 'On its way' : 'Sent'}
        big={money(+won.amount, won.asset).replace(/ \(.*/, '')}
        sub={`${money(1, won.asset).includes('(') ? `${+won.amount} ${won.asset} ` : ''}${won.from === name ? `on ${name}` : `from ${won.from} to ${name}`}`}
        chip={{ label: 'To', name: payee?.id ?? short(won.to), seed: won.to }}
        check={won.url ? { network: won.from, url: won.url } : undefined}
        footer="It's in your history."
        onDone={() => setWon(null)}
      />
    )
  if (evmPay)
    return (
      <EvmPay
        network={evmPay.network}
        to={evmPay.to}
        asset={evmPay.asset}
        amount={evmPay.amount}
        forWhom={evmPay.forWhom}
        onCancel={() => setEvmPay(null)}
        onSent={async (r) => {
          // It also watches the chain itself, so a miss here is harmless.
          if (evmPay.order) await bridge.deposit(address, evmPay.order, r.hash).catch(() => {})
          sentNow({ way: !!evmPay.order || !!r.pending, amount: evmPay.amount, asset: evmPay.asset === 'native' ? evmPay.network.native : evmPay.asset, from: evmPay.network.name, url: r.explorer })
          setEvmPay(null)
        }}
      />
    )
  if (suiPay)
    return (
      <div className="space-y-3">
        {suiPay.forWhom && <p className="text-sm">{suiPay.forWhom}</p>}
      <SuiSend
        to={suiPay.to}
        asset={suiPay.asset}
        amount={suiPay.amount}
        onCancel={() => setSuiPay(null)}
        onSent={async (r) => {
          setSuiPay(null)
          if (suiPay.id) await bridge.deposit(address, suiPay.id, r.digest).catch(() => {})
          sentNow({ way: !!suiPay.id, amount: suiPay.amount, asset: suiPay.asset, from: 'Sui', url: r.explorer })
        }}
      />
      </div>
    )

  if (solPay)
    return (
      <SolPay
        from={solana.address!}
        to={solPay.to}
        asset={solPay.asset}
        amount={solPay.amount}
        forWhom={solPay.forWhom}
        onCancel={() => setSolPay(null)}
        onSent={async (id, state) => {
          setSolPay(null)
          if (solPay.id) await bridge.deposit(address, solPay.id, id).catch(() => {})
          sentNow({ way: !!solPay.id || state === 'pending', amount: solPay.amount, asset: solPay.asset, from: 'Solana', url: `https://solscan.io/tx/${id}` })
          solana.reload()
        }}
      />
    )

  // The least the swap takes, from the server's refusal: shown by the amount, in naira.
  const tooSmall = viaSwap && coinPrice instanceof Error ? Number(/at least ([\d.]+) USDC/.exec(coinPrice.message)?.[1] ?? 0) : 0
  return (
    <Panel label={direct ? `Send on ${name}` : 'Send to another chain'} aside={direct ? undefined : <RoutePill cctp={viaCctp} swap={viaSwap} />}>
      <div className="space-y-4 p-5">
        {!direct && <ServiceNotice needs={[viaCctp ? 'circle' : 'swaps']} />}
        {onBack && (
          <button type="button" onClick={onBack} className="flex items-center gap-1 text-sm text-dim hover:text-fg">
            <ArrowLeft className="size-4" /> Back
          </button>
        )}
        {onDirect && (
          <button type="button" onClick={onDirect.go} className="inline-flex items-center gap-2 rounded-full border border-line py-1 pr-3 pl-1 text-sm text-dim hover:border-line-strong hover:text-fg">
            <TokenLogo symbol="SUI" network="Sui" className="size-6" /> Pay with your {onDirect.balance} SUI instead
          </button>
        )}
        {empty && <BuyFirst />}
        <div className="space-y-2">
          <PayingFrom
            auto={auto}
            value={`${src.chain}-${src.asset}`}
            note={!(Number(amount) > 0) || !pick.source ? undefined : pick.choosing ? 'Finding the cheapest way…' : direct ? `Already on ${name}, so it goes straight there` : pick.compared ? `Cheapest of ${pick.compared} ways to pay this` : 'You have enough here'}
            onChange={(k) => {
              const x = k ? sources.find((o) => `${o.chain}-${o.asset}` === k) : null
              setSrc(x ? { chain: x.chain, asset: x.asset } : null)
            }}
            coins={sources.map((x) => ({ key: `${x.chain}-${x.asset}`, symbol: x.asset, network: ORIGIN_NAME[x.chain], balance: x.balance }))}
          />
          {evmHome.needsSignIn && (
            <button type="button" onClick={evmHome.signIn} className="text-sm font-medium text-fg underline underline-offset-4">
              Sign in to pay from your wallets on other networks
            </button>
          )}
          <div className="pt-3">
            <AmountPad
              asset={auto ? 'USD' : asset}
              picker={auto ? <span className="mb-2 flex shrink-0 items-center gap-1.5 text-sm font-medium"><TokenLogo symbol={asset} className="size-6" /> {asset}</span> : undefined}
              value={amount}
              onChange={setAmount}
              have={auto ? dollars.total : have}
              most={auto ? String(dollars.most) : have != null && !fromStellar ? maxSpend(String(have), asset, src.chain) : undefined}
            />
          </div>
          {inParts ? (
            <SendInParts total={dollars.total} most={dollars.most} onUse={() => setAmount(String(Math.floor(dollars.most * 100) / 100))} />
          ) : short_ && !empty ? (
            <p className="text-xs text-bad">
              Not enough {asset}{viaCctp && total != null ? `: this needs ${money(total, 'USDC')} with fees` : ''}.{' '}
              <Link to="/app/buy" className="font-medium underline underline-offset-2">
                Buy USDC with naira
              </Link>
            </p>
          ) : tooClose ? (
            <p className="text-xs text-bad">Keep a little {asset} for the network fee: send at most {money(most!, asset)}.</p>
          ) : tooSmall ? (
            <p className="flex flex-wrap items-center gap-2 text-xs text-warn">
              {tok!.symbol} needs at least {money(tooSmall, 'USDC')}.
              <button type="button" onClick={() => setAmount(String(tooSmall))} className="rounded-full border border-current px-2.5 py-1 font-medium">
                Use {money(tooSmall, 'USDC').replace(/ \(.*/, '')}
              </button>
            </p>
          ) : (
            viaCctp && limits && Number(amount) > 0 && (Number(amount) < limits.minUsdc || Number(amount) > limits.maxUsdc) && <p className="text-xs text-warn">Send between {money(limits.minUsdc, 'USDC')} and {money(limits.maxUsdc, 'USDC')}.</p>
          )}
        </div>

        <div className={cx('grid gap-3', !payee && 'sm:grid-cols-2')}>
          {!payee && <Select label="To network" variant="dropdown" value={chain} onChange={(c) => (setChain(c), setToken(''), setTo((t) => (fits(c, t) && identify(t)?.chains.includes(c) ? t : '')))} options={dests.map((d) => ({ value: d.chain, label: d.name, description: d.tokens.map((t) => t.symbol).join(', '), icon: <NetworkLogo network={d.name} className="size-7" /> }))} />}
          <TheyReceive value={tok?.symbol ?? ''} onChange={(s) => (setToken(s), !auto && direct && s !== asset && setSrc(null))} options={[...new Set([...(direct ? [asset] : []), ...(dest?.tokens ?? []).map((t) => t.symbol)])]} />
        </div>

        {payee ? (
          <div className="flex items-center gap-3 rounded-2xl border border-line px-4 py-3">
            <NetworkLogo network={name} className="size-9" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{payee.id}</span>
              <span className="block font-mono text-xs break-all text-dim">{to}</span>
            </span>
          </div>
        ) : <Field
          label={`${name} address`}
          placeholder={PLACEHOLDER[chain] ?? '0x…'}
          value={to}
          onChange={(e) => typeTo(e.target.value)}
          hint={
            seen?.typo ? (
              <span className="text-bad">{seen.typo}</span>
            ) : elsewhere.length ? (
              <span className="text-bad">That is a {elsewhere.map((c) => NETWORK_NAME[c]).join(' or ')} address. {elsewhere.includes('stellar') ? <Link to={`/app/pay?to=${encodeURIComponent(to.trim())}`} className="font-medium underline underline-offset-2">Pay it on Stellar</Link> : elsewhere.includes('gno') ? <Link to={`/app/gno?to=${to.trim()}`} className="font-medium underline underline-offset-2">Send GNOT from your Gno wallet</Link> : elsewhere.length > 1 ? 'Pick that network above.' : `Klyro can't send there.`}</span>
            ) : mineThere ? (
              direct ? <span className="text-bad">This is your own {name} wallet, and the money is already there. Enter someone else's address.</span> : <span className="text-dim">This is your own {name} wallet.</span>
            ) : contact ? (
              <span className="text-dim">{contact.name}, from your contacts</span>
            ) : own && !direct ? (
              <button type="button" className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-dim hover:border-line-strong hover:text-fg" onClick={() => setTo(own)}>
                <Wallet className="size-3.5" /> Send to myself instead, {short(own)}
              </button>
            ) : chain === 'injective' && okTo ? (
              <span className="text-dim">{injTo ? `The same account as ${short(injTo)}. ` : ''}{viaSwap || (direct && asset === 'INJ') ? `They get INJ on Injective.` : 'They get USDC on Injective. To send INJ, pick it under They receive.'} An exchange that asks for a memo won't see it.</span>
            ) : to && !okTo ? (
              <span className="text-bad">{chain === 'injective' ? 'An address on Injective starts with inj1, or is 0x and 40 hex characters.' : evmChain ? `An address on ${name} is 0x and 40 hex characters.` : `That doesn't look like a ${name} address.`}</span>
            ) : undefined
          }
        />}

        {/* The whole route, before anything is signed. */}
        <dl className="divide-y divide-line rounded-2xl bg-raise/60 text-sm">
          <Line k="Route" v={<span className="inline-flex items-center gap-1.5">{ORIGIN_NAME[src.chain]} <ArrowRight className="size-3.5 text-faint" /> {name}</span>} />
          {direct ? (
            <>
              <Line k="They get" v={okAmount ? <Money amount={amount} symbol={asset} /> : '—'} />
              <Line k="Network fee" v={<span className="font-normal text-dim">Shown before you confirm</span>} />
              <Line k="Time" v={<span className="font-normal text-dim">Seconds</span>} />
            </>
          ) : viaSwap ? (
            <>
              <Line
                k="They get"
                v={!okAmount ? '—' : coinPrice instanceof Error ? (tooSmall ? '—' : <span className="text-bad">{coinPrice.message}</span>) : !coinQuote ? <Spin className="ml-auto size-4 text-dim" /> : <Money about amount={+Number(coinQuote.amountOut).toFixed(6)} symbol={tok!.symbol} className="font-display text-base font-semibold" />}
                sub={coinQuote ? `At least ${+Number(coinQuote.minOut).toFixed(6)} ${tok!.symbol}` : undefined}
              />
              <Line k="Fees" v={coinQuote ? <Money amount={+Number(coinQuote.fee).toFixed(6)} symbol="USDC" /> : '—'} sub={`Klyro's fee and ${name}'s network fees`} />
              <Line k="You pay" v={total != null ? <Money amount={total} symbol="USDC" className="font-display text-base font-semibold" /> : '—'} />
              <Line k="Time" v={<span className="font-normal text-dim">Usually one to three minutes</span>} />
            </>
          ) : viaCctp ? (
            <>
              <Line k="They get" v={okAmount ? <Money amount={amount} symbol="USDC" /> : '—'} />
              <Line k="Fees" v={fee == null ? '—' : gas instanceof Error ? <span className="text-bad">{gas.message}</span> : gasFee == null ? <Spin className="ml-auto size-4 text-dim" /> : <Money amount={+(fee + gasFee).toFixed(6)} symbol="USDC" />} sub={route?.fees.klyroBps != null ? `Klyro ${(route.fees.klyroBps / 100).toFixed(2)}%${flat ? ` + ${flat}` : ''}, ${name} gas, live, transfer ${route.fees.protocol}` : undefined} />
              <Line k="You pay" v={total != null ? <Money amount={total} symbol="USDC" className="font-display text-base font-semibold" /> : '—'} />
              <Line k="Time" v={<span className="font-normal text-dim">Minutes, once confirmed</span>} />
            </>
          ) : (
            <>
              <Line
                k="They get"
                v={!canPrice ? (tok ? `${tok.symbol} on ${name}` : '—') : price instanceof Error ? <span className="text-bad">{price.message}</span> : !price ? <Spin className="ml-auto size-4 text-dim" /> : <Money about amount={+Number(price.amountOut).toFixed(6)} symbol={price.symbol} className="font-display text-base font-semibold" />}
                sub={price && !(price instanceof Error) ? `At least ${+Number(price.minOut).toFixed(6)}. The bridge's cost is already taken out.` : undefined}
              />
              <Line k={fromStellar ? "Klyro's fee" : 'Network fee'} v={<span className="font-normal text-dim">On top, shown before you confirm</span>} />
            </>
          )}
        </dl>

        {!fromStellar && !direct && tok && !tok.assetId && <p className="text-sm text-dim">{tok.symbol} on {name} can't be sent from {ORIGIN_NAME[src.chain]}. Pick another token or send from Stellar.</p>}
        {askFirst ? (
          <FirstChainCheck chain={name} address={to.trim()} onYes={send} onNo={() => setAskFirst(false)} />
        ) : (
          <Button variant="primary" className="w-full" disabled={!ready} onClick={send}>
            {busy ? <Busy>Working…</Busy> : okAmount ? `Send ${money(amount, asset)}` : 'Send'}
          </Button>
        )}
        <p className="text-xs text-dim">
          {direct
            ? `Sent straight from your own ${name} wallet. Your fingerprint or face signs. It can't be undone, so check the address.`
            : viaSwap
            ? `Your fingerprint or face signs a normal payment to Klyro, so your limits, approved addresses and lock still apply. The USDC goes to ${name}, is swapped there and paid to that address. If that can't be done at the least shown, you get everything back.`
            : viaCctp
            ? "Your fingerprint or face signs a normal payment to Klyro, so your limits, approved addresses and lock still apply. Klyro burns it on Stellar within seconds; if that can't happen, you get everything back."
            : srcNet || src.chain === 'sui' || src.chain === 'sol'
            ? `Through a cross-chain swap network, from your own ${ORIGIN_NAME[src.chain]} wallet. Your Klyro limits and lock do not apply there. If the bridge can't deliver, the money comes back to that wallet.`
            : "Through a cross-chain swap network. Your fingerprint or face signs a normal payment, so your limits and lock still apply. If the bridge can't deliver, the money comes back to this account."}
        </p>
      </div>
    </Panel>
  )
}

/** Nothing to send yet: the way in is naira. */
const BuyFirst = () => (
  <div className="flex items-center gap-3 rounded-2xl border border-acid/40 bg-acid/8 p-3.5">
    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-acid text-on-acid">
      <ShoppingCart className="size-[18px]" strokeWidth={2} />
    </span>
    <span className="min-w-0 flex-1 text-sm">
      <span className="block font-semibold">You have no USDC or XLM to send yet</span>
      <span className="block text-dim">Buy USDC with naira by bank transfer, then send it to any network from here.</span>
    </span>
    <Link to="/app/buy" className="shrink-0 rounded-full bg-acid px-3.5 py-2 text-xs font-semibold text-on-acid hover:opacity-90">
      Buy with naira
    </Link>
  </div>
)

const RoutePill = ({ cctp, swap }: { cctp: boolean; swap?: boolean }) => (
  <span className={cx('shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', cctp ? 'bg-mint/15 text-mint' : 'bg-raise text-dim')}>
    {cctp ? (
      <>
        {swap ? 'Circle, then a swap' : 'Native USDC'}
      </>
    ) : (
      <>
        <span className="sm:hidden">Bridge</span>
        <span className="hidden sm:inline">Swap network</span>
      </>
    )}
  </span>
)

const Line = ({ k, v, sub }: { k: string; v: React.ReactNode; sub?: string }) => (
  <div className="flex items-start justify-between gap-4 px-4 py-2.5">
    <dt className="shrink-0 text-dim">{k}</dt>
    <dd className="min-w-0 text-right font-medium">
      {v}
      {sub && <span className="block text-xs font-normal text-faint">{sub}</span>}
    </dd>
  </div>
)

/* ------------------------------------------------------------------ bring in */

/** The route in three plain steps, before anything is asked. */
function HowItWorks({ symbol = 'crypto', chainName = 'its network', chain }: { symbol?: string; chainName?: string; chain?: string }) {
  const steps = [
    ['Get an address', `Say how much ${symbol} you'll send, or leave it blank if you're not sure. You get a one-time address.`],
    ['Send it', `Send the ${symbol} on ${chainName} to that address, from any wallet or exchange.`],
    ['Get dollars', `It's swapped for you and lands in your balance as USDC, usually in ${bridgeWait(chain)}.`],
  ]
  return (
    <ol className="grid gap-2 sm:grid-cols-3">
      {steps.map(([t, d], i) => (
        <li key={t} className="rounded-2xl bg-raise/60 p-3">
          <span className="grid size-6 place-items-center rounded-full bg-panel font-display text-xs font-semibold">{i + 1}</span>
          <p className="mt-2 text-sm font-medium">{t}</p>
          <p className="mt-0.5 text-xs text-dim">{d}</p>
        </li>
      ))}
    </ol>
  )
}

/** Where a one-time deposit is, in four steps, from the order's status. */
/** Deposit addresses the person called off. The bridge has no cancel call, so this only hides them here. */
const HIDDEN = 'klyro.receive.cancelled'
const hiddenIds = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(HIDDEN) ?? '[]')
  } catch {
    return []
  }
}

const IN_STEP: Partial<Record<ReceiveStatus, number>> = { awaiting_deposit: 0, deposited: 1, incomplete: 1, processing: 2, received: 2, requires_attention: 2, credited: 3 }
function InProgress({ o }: { o: ReceiveOrder }) {
  const at = IN_STEP[o.status] ?? 0
  const labels = [`Waiting for your ${o.from.symbol}`, `Seen on ${o.from.chainName}`, 'Swapping to USDC', 'In your balance']
  return (
    <ol className="space-y-2.5 rounded-2xl bg-raise/60 p-4">
      {labels.map((l, i) => {
        const done = i < at || o.status === 'credited'
        const now = i === at && o.status !== 'credited'
        return (
          <li key={l} className={cx('flex items-center gap-2.5 text-sm', !done && !now && 'text-faint')}>
            <span className={cx('grid size-5 shrink-0 place-items-center rounded-full', done ? 'bg-mint text-ink' : now ? 'bg-acid/20 text-acid-ink' : 'bg-panel')}>
              {done ? <Check className="size-3" strokeWidth={3} /> : now ? <Spin className="size-3" /> : null}
            </span>
            <span className={cx(now && 'font-medium')}>{l}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** What a wallet should scan: a BIP-21 link for Bitcoin (address and amount), the address elsewhere. */
const payUri = (o: ReceiveOrder) => (o.from.chain === 'btc' ? `bitcoin:${o.deposit.address}?amount=${o.amount}` : o.deposit.address)

/** Bringing crypto in from another network. Given a `source`, the token is fixed and the route goes unnamed (the Receive page). */
export function ReceiveFlow({ source }: { source?: string } = {}) {
  const address = myAddress()!
  const [opts, setOpts] = useState<{ available: boolean; reason?: string; sources: ReceiveSource[]; feeBps?: number; flatUsdc?: number } | null>(null)
  const [src, setSrc] = useState('')
  const [amount, setAmount] = useState('')
  const [refund, setRefund] = useState('')
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  const [order, setOrder] = useState<ReceiveOrder | null>(null)
  useEffect(() => {
    receiveCrypto.options().then((o) => (setOpts(o), setSrc((s) => source || s || o.sources[0]?.assetId || '')), () => setOpts({ available: false, reason: 'The bridge is not answering.', sources: [] }))
    // Pick up an address already handed out and still waiting.
    receiveCrypto.list(address).then((r) => setOrder(r.items.find((o) => !o.payTo && o.status === 'awaiting_deposit' && Date.parse(o.deadline) > Date.now() && !hiddenIds().includes(o.id)) ?? null), () => {})
  }, [address, source])

  // Follow the order so the steps move on their own.
  const live = order && !['credited', 'refunded', 'failed', 'expired'].includes(order.status)
  useEffect(() => {
    if (!live || !order) return
    const t = setInterval(() => receiveCrypto.get(address, order.id).then((r) => setOrder(r.order), () => {}), 15_000)
    return () => clearInterval(t)
  }, [live, order?.id, address]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!opts) return <Skeleton className="h-80 w-full rounded-2xl" />
  if (!opts.available)
    return (
      <Panel label="Bring crypto in">
        <p className="p-5 text-sm text-dim">{opts.reason}</p>
      </Panel>
    )
  const screen = <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
  if (order)
    return (
      <>
      <Panel label={`Send ${order.from.symbol} on ${order.from.chainName}`} aside={source ? undefined : <RoutePill cctp={false} />}>
        <div className="space-y-4 p-5">
          {order.status === 'credited' ? (
            <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 text-sm font-medium text-mint">
              <CheckCircle2 className="size-5 shrink-0" /> {order.credited ?? order.expectedUsdc} USDC is in your balance.
            </p>
          ) : order.status in IN_STEP ? (
            order.status !== 'awaiting_deposit' && <InProgress o={order} />
          ) : (
            <p className="rounded-xl bg-raise/60 px-3.5 py-3 text-sm">
              <b>{IN_STATUS[order.status][0]}.</b>{' '}
              {order.status === 'refunded' ? `The ${order.from.symbol} went back to ${short(order.refundTo)}.` : order.status === 'expired' ? 'Nothing arrived in time. Get a new address to try again.' : `Coins that can't be swapped go back to ${short(order.refundTo)}.`}
            </p>
          )}
          {order.status === 'awaiting_deposit' && (
          <>
          <p className="text-sm">
            {order.flexible ? 'Send any amount from' : 'Send exactly'}{' '}
            <span className="font-mono font-semibold">
              {order.amount} {order.from.symbol}
            </span>{order.flexible ? ' up' : ''}{' '}
            on <b>{order.from.chainName}</b> to this address, once, before {new Date(order.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
          </p>
          <div className="flex flex-col items-center gap-4 rounded-2xl bg-raise/60 p-4 sm:flex-row sm:items-start">
            <QrCode url={payUri(order)} />
            <div className="w-full min-w-0 space-y-2 text-sm">
              <p className="break-all font-mono text-xs">{order.deposit.address}</p>
              <CopyText value={order.deposit.address} display="Copy address" className="text-xs" />
              {order.deposit.memo && (
                <p className="text-xs">
                  Memo, required: <CopyText value={order.deposit.memo} className="font-mono" />
                </p>
              )}
            </div>
          </div>
          <dl className="divide-y divide-line rounded-2xl bg-raise/60 text-sm">
            <Line k="You get" v={<span className="font-display text-base font-semibold tabular-nums">{order.flexible ? 'What arrives, as' : `≈ ${order.expectedUsdc}`} USDC</span>} sub={`At least ${order.minUsdc}, after Klyro's ${(order.klyroFeeBps / 100).toFixed(2)}%${Number(order.klyroFlatUsdc) ? ` + ${order.klyroFlatUsdc} USDC` : ''}`} />
            <Line k="Refunds go to" v={<span className="font-mono text-xs">{short(order.refundTo)}</span>} />
          </dl>
          <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
            <TriangleAlert className="size-4 shrink-0" /> Only {order.from.symbol} on {order.from.chainName}. Another token or network is lost, or refunded to {short(order.refundTo)}, not to Klyro.
          </p>
          <p className="rounded-xl bg-raise/60 px-3 py-2 text-xs text-dim">
            <b className="text-fg">Sending from an exchange?</b> Most take a withdrawal fee out of what you send. Add it on top so {order.flexible ? 'at least' : 'exactly'} {order.amount} {order.from.symbol} arrives, or the swap may stop and refund.
          </p>
          <InProgress o={order} />
          <p className="text-center text-xs text-dim">This page updates by itself. Usually done in {bridgeWait(order.from.chain)} after you send.</p>
          </>
          )}
          {order.status === 'awaiting_deposit' ? (
            <Button
              variant="danger"
              className="w-full"
              onClick={() =>
                setCancelling({
                  title: 'Cancel this deposit?',
                  what: `${order.amount} ${order.from.symbol}`,
                  note: "Don't send anything to the address after cancelling. If you already sent the coins, keep it: they still arrive.",
                  run: async () => {
                    localStorage.setItem(HIDDEN, JSON.stringify([...hiddenIds(), order.id].slice(-20)))
                    setOrder(null)
                  },
                })
              }
            >
              Cancel
            </Button>
          ) : (
            <Button className="w-full" onClick={() => setOrder(null)}>
              New deposit address
            </Button>
          )}
        </div>
      </Panel>
      {screen}
      </>
    )

  const s = opts.sources.find((x) => x.assetId === src)
  const go = async () => {
    setBusy(true)
    try {
      const r = await receiveCrypto.create(address, { sourceAsset: src, ...(amount.trim() ? { amount: amount.trim() } : {}), refundTo: refund.trim() })
      setOrder(r.order)
      setAmount('')
      changed()
    } catch (e) {
      toast.error('No deposit address', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
    {screen}
    <Panel label={source && s ? `${s.symbol} on ${s.chainName}` : 'Bring crypto in'} aside={source ? undefined : <RoutePill cctp={false} />}>
      <div className="space-y-4 p-5">
        <ServiceNotice needs={['swaps']} />
        <HowItWorks symbol={s?.symbol} chainName={s?.chainName} chain={s?.chain} />
        {!source && <Select label="Send from" value={src} onChange={setSrc} options={opts.sources.map((x) => ({ value: x.assetId, label: `${x.symbol} on ${x.chainName}` }))} />}
        <Field label="Amount (optional)" placeholder="Not sure? Leave it blank" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix={s?.symbol} hint={s?.minUsd ? `Leave it blank to send any amount above $${s.minUsd}. You get whatever arrives, as USDC.` : "Leave it blank to send any amount above the bridge's small minimum. You get whatever arrives, as USDC."} />
        {s?.minUsd && <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-sm text-warn">Send at least ${s.minUsd} of {s.symbol}. {s.chainName} has this minimum for now, and less can't be swapped.</p>}
        <Field
          label={`Your ${s?.chainName ?? ''} address, for refunds`}
          placeholder={s?.chain === 'btc' ? 'bc1…' : s?.chain === 'tron' ? 'T…' : 'Your address there'}
          value={refund}
          onChange={(e) => setRefund(cleanAddress(e.target.value))}
          hint="Only used if something goes wrong: if the swap can't finish, the coins go back here. Use an address you control, not an exchange deposit address."
        />
        <Button variant="primary" className="w-full" disabled={busy || !s || (amount.trim() !== '' && !(Number(amount) > 0)) || refund.trim().length < 20} onClick={go}>
          {busy ? <Busy>Getting an address…</Busy> : 'Get deposit address'}
        </Button>
        <p className="text-xs text-dim">
          {!source && 'Through a cross-chain swap network. '}Checked on Stellar before Klyro credits it. Klyro's fee is {((opts.feeBps ?? 0) / 100).toFixed(2)}%{opts.flatUsdc ? ` + ${opts.flatUsdc} USDC` : ''}.
        </p>
      </div>
    </Panel>
    </>
  )
}

type Tone = 'done' | 'moving' | 'bad' | 'idle'
/** A receive order's status, as words (the receive flow shows it while the order is open). */
const IN_STATUS: Record<ReceiveStatus, [string, Tone]> = {
  awaiting_deposit: ['Waiting for the deposit', 'idle'],
  deposited: ['Deposit seen', 'moving'],
  processing: ['Swapping', 'moving'],
  incomplete: ['Not enough arrived', 'bad'],
  received: ['Crediting', 'moving'],
  credited: ['Received', 'done'],
  refunded: ['Refunded to sender', 'done'],
  failed: ['Failed', 'bad'],
  expired: ['Expired', 'idle'],
  requires_attention: ['Klyro is checking', 'bad'],
}
