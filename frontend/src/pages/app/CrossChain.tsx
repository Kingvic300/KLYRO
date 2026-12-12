/**
 * Cross-chain: money between Stellar and other networks, laid out like the naira account. Two
 * directions on the left (send out, bring in), one activity list on the right.
 *
 * Sending picks the route itself: USDC to a chain Circle's CCTP reaches goes through CCTP (burned on
 * Stellar, Circle's own USDC minted there); every other token or chain goes through the NEAR Intents
 * bridge. Bringing in (BTC, USDT, USDC from elsewhere) always arrives as USDC on Stellar.
 */
import { useEffect, useMemo, useState } from 'react'
import { DoneButton } from '../../components/DoneButton'
import { cleanAddress } from '../../lib/bytes'
import { Link, useSearchParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Check, CheckCircle2, ExternalLink, Loader2, Route as RouteIcon, ShoppingCart, TriangleAlert } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { useStellarState } from '../../components/StellarGate'
import { Button, CopyText, Field, PageHead, Panel, Segmented, Skeleton, ago, cx } from '../../components/ui'
import { QrCode } from '../../components/QrCode'
import { Select } from '../../components/Select'
import { toast } from '../../components/Toast'
import { useSuiHome } from '../../components/SuiSend'
import { useStore } from '../../lib/store'
import {
  bridge,
  crossChain,
  evm,
  myAddress,
  receiveCrypto,
  short,
  type BridgeDestination,
  type BridgeOrder,
  type CrossChainRoute,
  type CrossChainStatus,
  type CrossChainTransfer,
  type ReceiveOrder,
  type ReceiveSource,
  type ReceiveStatus,
} from '../../lib/stellar'

const NAME: Record<string, string> = { stellar: 'Stellar', base: 'Base', monad: 'Monad', ethereum: 'Ethereum', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', avalanche: 'Avalanche', unichain: 'Unichain', linea: 'Linea', sonic: 'Sonic', bsc: 'BNB Chain', btc: 'Bitcoin', tron: 'Tron', ton: 'TON', aptos: 'Aptos', sol: 'Solana', sui: 'Sui', starknet: 'Starknet' }
/** The bridge names some chains differently from CCTP: one id per chain on this page. */
const CHAIN_ID: Record<string, string> = { eth: 'ethereum', arb: 'arbitrum', op: 'optimism', pol: 'polygon', avax: 'avalanche' }
const chainOf = (bridgeChain: string) => CHAIN_ID[bridgeChain] ?? bridgeChain
const nameOf = (chain: string, fallback?: string) => NAME[chain] ?? fallback ?? chain
const PLACEHOLDER: Record<string, string> = { sol: 'Solana address', btc: 'bc1… or 1… / 3…', tron: 'T…', ton: 'UQ… or EQ…', sui: '0x… (64 hex)', aptos: '0x…' }
/** Tells the activity list (and the balance) that something was just sent or ordered. */
const CHANGED = 'klyro:cross-chain-changed'
const changed = () => window.dispatchEvent(new Event(CHANGED))

type Dir = 'out' | 'in'

export default function CrossChainPage() {
  const [params, setParams] = useSearchParams()
  const dir: Dir = params.get('dir') === 'in' ? 'in' : 'out'
  const setDir = (d: Dir) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        if (d === 'in') n.set('dir', 'in')
        else n.delete('dir')
        return n
      },
      { replace: true },
    )
  if (!myAddress()) return <PageHead title="Cross-chain">Sign in to move money between networks.</PageHead>
  return (
    <>
      <PageHead title="Cross-chain">Send your dollars or XLM to another network, or bring crypto in from one as USDC. Every transfer shows on the right until it lands.</PageHead>
      <motion.div initial="hidden" animate="show" className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <DirectionSwitch dir={dir} onChange={setDir} />
          {dir === 'out' ? <SendFlow /> : <ReceiveFlow />}
        </div>
        <div className="min-w-0 space-y-4">
          <Activity />
          <RoutesCard />
        </div>
      </motion.div>
      <DoneButton />
    </>
  )
}

function DirectionSwitch({ dir, onChange }: { dir: Dir; onChange: (d: Dir) => void }) {
  const opt = (d: Dir, Icon: typeof ArrowDownLeft, title: string, sub: string) => {
    const on = d === dir
    return (
      <button
        role="tab"
        aria-selected={on}
        onClick={() => onChange(d)}
        className={cx('flex min-w-0 items-center gap-3 rounded-xl border p-3.5 text-left transition-colors', on ? 'border-acid bg-acid/8' : 'border-line hover:border-line-strong')}
      >
        <span className={cx('grid size-9 shrink-0 place-items-center rounded-lg', on ? 'bg-acid text-on-acid' : 'bg-raise text-dim')}>
          <Icon className="size-[18px]" strokeWidth={2} />
        </span>
        <span className="min-w-0">
          <span className="block font-semibold">{title}</span>
          <span className="block truncate text-xs text-dim">{sub}</span>
        </span>
      </button>
    )
  }
  return (
    <div role="tablist" aria-label="Direction" className="grid grid-cols-2 gap-2">
      {opt('out', ArrowUpRight, 'Send out', 'To another chain')}
      {opt('in', ArrowDownLeft, 'Bring in', 'Arrives as USDC')}
    </div>
  )
}

function useBaseAddress() {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [addr, setAddr] = useState<string | null>(null)
  useEffect(() => {
    if (rec && rec.kind !== 'browser') evm.account(rec.publicKey).then((d) => setAddr(d.networks.find((n) => n.address)?.address ?? null), () => {})
  }, [rec])
  return addr
}

/* ------------------------------------------------------------------ send out */

type Dest = { chain: string; name: string; tokens: { symbol: string; cctp: boolean; assetId: string | null }[] }

/** Every chain the account can send to, each with the tokens it can receive there and how. */
function destinations(cctp: CrossChainRoute[], bridged: BridgeDestination[]): Dest[] {
  const by = new Map<string, Dest>()
  const get = (chain: string, name: string) => by.get(chain) ?? (by.set(chain, { chain, name, tokens: [] }), by.get(chain)!)
  for (const r of cctp) if (r.available) get(r.to, nameOf(r.to)).tokens.push({ symbol: 'USDC', cctp: true, assetId: null })
  for (const b of bridged) {
    const d = get(chainOf(b.chain), nameOf(chainOf(b.chain), b.chainName))
    const t = d.tokens.find((x) => x.symbol === b.symbol)
    if (t) t.assetId ??= b.assetId
    else d.tokens.push({ symbol: b.symbol, cctp: false, assetId: b.assetId })
  }
  // Circle's chains first (cheapest for dollars), then by name.
  return [...by.values()].sort((a, b) => Number(b.tokens.some((t) => t.cctp)) - Number(a.tokens.some((t) => t.cctp)) || a.name.localeCompare(b.name))
}

function SendFlow() {
  const address = myAddress()!
  const mine = useBaseAddress()
  const suiHome = useSuiHome().home?.address ?? null
  const { state: wallet } = useStellarState()
  const [params] = useSearchParams()
  const [cctp, setCctp] = useState<CrossChainRoute[] | null>(null)
  const [bridged, setBridged] = useState<{ available: boolean; reason?: string; destinations: BridgeDestination[] } | null>(null)
  const [asset, setAsset] = useState<'USDC' | 'XLM'>('USDC')
  // Handed over from Pay (?chain=sui&to=0x…): the network and recipient, already chosen.
  const [picked, setChain] = useState(() => params.get('chain') ?? '')
  const [token, setToken] = useState(() => '')
  const [amount, setAmount] = useState('')
  const [to, setTo] = useState(() => cleanAddress(params.get('to') ?? ''))
  const [busy, setBusy] = useState(false)
  // The destination's gas in USDC (CCTP only); null while loading, an Error when it can't be quoted.
  const [gas, setGas] = useState<string | null | Error>(null)

  useEffect(() => {
    crossChain.routes().then((r) => setCctp(r.routes.filter((x) => x.protocol === 'cctp' && x.from === 'stellar')), () => setCctp([]))
    bridge.options().then(setBridged, () => setBridged({ available: false, reason: 'The bridge is not answering.', destinations: [] }))
  }, [])
  const dests = useMemo(() => (cctp && bridged ? destinations(cctp, bridged.available ? bridged.destinations : []) : null), [cctp, bridged])
  // Until one is picked: what Swap handed over (?bridge=<assetId>), else Base, else the first chain.
  const handed = bridged?.destinations.find((b) => b.assetId === params.get('bridge'))
  const chain = (dests?.some((d) => d.chain === picked) ? picked : '') || (handed ? chainOf(handed.chain) : (dests?.find((d) => d.chain === 'base')?.chain ?? dests?.[0]?.chain ?? ''))
  const dest = dests?.find((d) => d.chain === chain)
  const want = token || (handed && !picked ? handed.symbol : 'USDC')
  const tok = dest?.tokens.find((t) => t.symbol === want) ?? dest?.tokens[0]
  // Circle when it is dollars in and dollars out on a chain CCTP reaches; the bridge otherwise.
  const viaCctp = !!tok?.cctp && asset === 'USDC'
  const assetId = viaCctp ? null : (tok?.assetId ?? null)
  const route = viaCctp ? cctp?.find((r) => r.to === chain) : undefined
  useEffect(() => {
    if (!viaCctp) return
    setGas(null)
    crossChain.fee(chain).then((r) => setGas(r.networkFee), (e) => setGas(e as Error))
  }, [chain, viaCctp])

  if (!dests) return <Skeleton className="h-96 w-full rounded-2xl" />
  if (!dests.length)
    return (
      <Panel label="Send to another chain">
        <p className="p-5 text-sm text-dim">{bridged?.reason ?? cctp?.[0]?.reason ?? 'Sending to other chains is not switched on yet.'}</p>
      </Panel>
    )

  const name = dest?.name ?? chain
  // The account's own wallet on this chain, when Klyro holds one.
  const own = chain === 'base' ? mine : chain === 'sui' ? suiHome : null
  const evmChain = viaCctp || /^0x/.test(PLACEHOLDER[chain] ?? '0x')
  const limits = route?.limits
  const okAmount = viaCctp ? /^\d{1,9}(\.\d{1,6})?$/.test(amount) && !!limits && Number(amount) >= limits.minUsdc && Number(amount) <= limits.maxUsdc : /^\d{1,9}(\.\d{1,7})?$/.test(amount) && Number(amount) > 0
  const okTo = viaCctp ? /^0x[0-9a-fA-F]{40}$/.test(to.trim()) : to.trim().length >= 20
  // As the server computes them: basis points rounded up to 6 decimals, plus the flat fee and gas.
  const flat = route?.fees.flatUsdc ?? 0
  const fee = viaCctp && okAmount && route?.fees.klyroBps != null ? +(Math.ceil(((Number(amount) * route.fees.klyroBps) / 10_000) * 1e6) / 1e6 + flat).toFixed(6) : null
  const gasFee = typeof gas === 'string' ? Number(gas) : null
  const total = fee != null && gasFee != null ? +(Number(amount) + fee + gasFee).toFixed(6) : null
  // What the account holds (null until the wallet has loaded): a send it can't cover is stopped here.
  const have = wallet ? Number(wallet.balances[asset] ?? 0) : null
  const empty = wallet ? !(Number(wallet.balances.USDC ?? 0) > 0) && !(Number(wallet.balances.XLM ?? 0) > 0) : false
  const needs = okAmount ? (viaCctp ? total : Number(amount)) : null
  const short_ = have != null && needs != null && needs > have
  const ready = okAmount && okTo && !busy && !short_ && !empty && (viaCctp ? typeof gas === 'string' : !!assetId)

  const send = async () => {
    setBusy(true)
    try {
      if (viaCctp) {
        const r = await crossChain.create(address, { to: chain, recipient: to.trim(), amount })
        if (!(await reviewStellar(r.action, { requestId: r.requestId }))) return
        toast.success(`On its way to ${name}`, `${amount} USDC: burned on Stellar now, arrives on ${name} once confirmed.`)
      } else {
        const q = await bridge.quote(address, { asset, amount, destAsset: assetId!, recipient: to.trim() })
        toast.info(`About ${q.order.expectedOut} ${q.order.to.symbol} on ${q.order.to.chainName}`, `At least ${q.order.minOut}. Review the payment next.`)
        const sent = await reviewStellar(q.action, { requestId: q.requestId })
        if (!sent) return
        await bridge.deposit(address, q.order.id, sent.hash)
        toast.success('On its way', `${amount} ${asset} to ${q.order.to.symbol} on ${q.order.to.chainName}`)
      }
      setAmount('')
      changed()
    } catch (e) {
      toast.error('Not sent', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel label="Send to another chain" aside={<RoutePill cctp={viaCctp} />}>
      <div className="space-y-4 p-5">
        {empty && <BuyFirst />}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-dim">You send</span>
            <Segmented value={asset} options={[{ value: 'USDC', label: 'USDC' }, { value: 'XLM', label: 'XLM' }]} onChange={setAsset} />
          </div>
          <Field
            label="Amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
            suffix={asset}
            hint={
              short_ && !empty ? (
                <span className="text-bad">
                  Not enough {asset}: you have {+have!.toFixed(asset === 'USDC' ? 2 : 4)}
                  {viaCctp ? ` and this needs ${total} with fees` : ''}.{' '}
                  <Link to="/app/buy" className="font-medium underline underline-offset-2">
                    Buy USDC with naira
                  </Link>
                </span>
              ) : (
                [have != null && `You have ${+have.toFixed(asset === 'USDC' ? 2 : 4)} ${asset}.`, viaCctp && limits && `${limits.minUsdc} to ${limits.maxUsdc.toLocaleString()} USDC.`].filter(Boolean).join(' ') || undefined
              )
            }
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="To network" value={chain} onChange={(c) => (setChain(c), setToken(''), setTo((t) => (/^0x[0-9a-fA-F]{40}$/.test(t) && !PLACEHOLDER[c] ? t : '')))} options={dests.map((d) => ({ value: d.chain, label: d.name }))} />
          <Select label="They receive" value={tok?.symbol ?? ''} onChange={setToken} options={(dest?.tokens ?? []).map((t) => ({ value: t.symbol, label: t.symbol }))} />
        </div>

        <Field
          label={`${name} address`}
          placeholder={PLACEHOLDER[chain] ?? '0x…'}
          value={to}
          onChange={(e) => setTo(cleanAddress(e.target.value))}
          hint={
            own && to.trim().toLowerCase() !== own.toLowerCase() ? (
              <button type="button" className="text-acid-ink underline-offset-2 hover:underline" onClick={() => setTo(own)}>
                Use my Klyro {name} wallet ({short(own)})
              </button>
            ) : to && !okTo ? (
              <span className="text-bad">{evmChain ? `An address on ${name} is 0x and 40 hex characters.` : `That doesn't look like a ${name} address.`}</span>
            ) : undefined
          }
        />

        {/* The whole route, before anything is signed. */}
        <dl className="divide-y divide-line rounded-2xl bg-raise/60 text-sm">
          <Line k="Route" v={<span className="inline-flex items-center gap-1.5">Stellar <ArrowRight className="size-3.5 text-faint" /> {name}</span>} />
          {viaCctp ? (
            <>
              <Line k="They get" v={okAmount ? `${amount} USDC, native` : '—'} />
              <Line k="Fees" v={fee == null ? '—' : gas instanceof Error ? <span className="text-bad">{gas.message}</span> : gasFee == null ? <Loader2 className="ml-auto size-4 animate-spin text-dim" /> : `${+(fee + gasFee).toFixed(6)} USDC`} sub={route?.fees.klyroBps != null ? `Klyro ${(route.fees.klyroBps / 100).toFixed(2)}%${flat ? ` + ${flat}` : ''} · ${name} gas, live · transfer ${route.fees.protocol}` : undefined} />
              <Line k="You pay" v={total != null ? <span className="font-display text-base font-semibold tabular-nums">{total} USDC</span> : '—'} />
              <Line k="Time" v={<span className="font-normal text-dim">Minutes, once confirmed</span>} />
            </>
          ) : (
            <>
              <Line k="They get" v={tok ? `${tok.symbol} on ${name}` : '—'} />
              <Line k="Price and fees" v={<span className="font-normal text-dim">Quoted before you sign</span>} />
            </>
          )}
        </dl>

        <Button variant="primary" className="w-full" disabled={!ready} onClick={send}>
          {busy ? 'Working…' : viaCctp ? 'Review and send' : 'Get quote and review'}
        </Button>
        <p className="text-xs text-dim">
          {viaCctp
            ? "Your passkey signs a normal payment to Klyro, so your limits, approved addresses and lock still apply. Klyro burns it on Stellar within seconds; if that can't happen, you get everything back."
            : "Through a cross-chain swap network. Your passkey signs a normal payment, so your limits and lock still apply. If the bridge can't deliver, the money comes back to this account."}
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

const RoutePill = ({ cctp }: { cctp: boolean }) => (
  <span className={cx('shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', cctp ? 'bg-mint/15 text-mint' : 'bg-raise text-dim')}>
    {cctp ? (
      <>
        Native USDC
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

/** How long it usually takes: Bitcoin waits for confirmations, stablecoin chains settle in minutes. */
const usualTime = (chain?: string) => (chain === 'btc' ? '20 to 60 minutes' : 'a few minutes')

/** The route in three plain steps, before anything is asked. */
function HowItWorks({ symbol = 'crypto', chainName = 'its network', chain }: { symbol?: string; chainName?: string; chain?: string }) {
  const steps = [
    ['Say how much', `Tell us how much ${symbol} you'll send. You get a one-time address for it.`],
    ['Send it', `Send the ${symbol} on ${chainName} to that address, from any wallet or exchange.`],
    ['Get dollars', `It's swapped for you and lands in your balance as USDC, usually in ${usualTime(chain)}.`],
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
              {done ? <Check className="size-3" strokeWidth={3} /> : now ? <Loader2 className="size-3 animate-spin" /> : null}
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
  const [order, setOrder] = useState<ReceiveOrder | null>(null)
  useEffect(() => {
    receiveCrypto.options().then((o) => (setOpts(o), setSrc((s) => source || s || o.sources[0]?.assetId || '')), () => setOpts({ available: false, reason: 'The bridge is not answering.', sources: [] }))
    // Pick up an address already handed out and still waiting.
    receiveCrypto.list(address).then((r) => setOrder(r.items.find((o) => o.status === 'awaiting_deposit' && Date.parse(o.deadline) > Date.now()) ?? null), () => {})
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
  if (order)
    return (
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
            Send exactly{' '}
            <span className="font-mono font-semibold">
              {order.amount} {order.from.symbol}
            </span>{' '}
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
            <Line k="You get" v={<span className="font-display text-base font-semibold tabular-nums">≈ {order.expectedUsdc} USDC</span>} sub={`At least ${order.minUsdc}, after Klyro's ${(order.klyroFeeBps / 100).toFixed(2)}%${Number(order.klyroFlatUsdc) ? ` + ${order.klyroFlatUsdc} USDC` : ''}`} />
            <Line k="Refunds go to" v={<span className="font-mono text-xs">{short(order.refundTo)}</span>} />
          </dl>
          <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
            <TriangleAlert className="size-4 shrink-0" /> Only {order.from.symbol} on {order.from.chainName}. Another token or network is lost, or refunded to {short(order.refundTo)}, not to Klyro.
          </p>
          <p className="rounded-xl bg-raise/60 px-3 py-2 text-xs text-dim">
            <b className="text-fg">Sending from an exchange?</b> Most take a withdrawal fee out of what you send. Add it on top so exactly {order.amount} {order.from.symbol} arrives, or the swap may stop and refund.
          </p>
          <InProgress o={order} />
          <p className="text-center text-xs text-dim">This page updates by itself. Usually done in {usualTime(order.from.chain)} after you send.</p>
          </>
          )}
          <Button className="w-full" onClick={() => setOrder(null)}>
            New deposit address
          </Button>
        </div>
      </Panel>
    )

  const s = opts.sources.find((x) => x.assetId === src)
  const go = async () => {
    setBusy(true)
    try {
      const r = await receiveCrypto.create(address, { sourceAsset: src, amount: amount.trim(), refundTo: refund.trim() })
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
    <Panel label={source && s ? `${s.symbol} on ${s.chainName}` : 'Bring crypto in'} aside={source ? undefined : <RoutePill cctp={false} />}>
      <div className="space-y-4 p-5">
        <HowItWorks symbol={s?.symbol} chainName={s?.chainName} chain={s?.chain} />
        {!source && <Select label="Send from" value={src} onChange={setSrc} options={opts.sources.map((x) => ({ value: x.assetId, label: `${x.symbol} on ${x.chainName}` }))} />}
        <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix={s?.symbol} hint={s?.symbol === 'BTC' ? 'The bridge sets a minimum, about 0.000083 BTC (around $4) right now.' : 'The bridge sets a small minimum; it tells you if the amount is too low.'} />
        <Field
          label={`Your ${s?.chainName ?? ''} address, for refunds`}
          placeholder={s?.chain === 'btc' ? 'bc1…' : s?.chain === 'tron' ? 'T…' : 'Your address there'}
          value={refund}
          onChange={(e) => setRefund(cleanAddress(e.target.value))}
          hint="Only used if something goes wrong: if the swap can't finish, the coins go back here. Use an address you control, not an exchange deposit address."
        />
        <Button variant="primary" className="w-full" disabled={busy || !s || !(Number(amount) > 0) || refund.trim().length < 20} onClick={go}>
          {busy ? 'Getting an address…' : 'Get deposit address'}
        </Button>
        <p className="text-xs text-dim">
          {!source && 'Through a cross-chain swap network. '}Checked on Stellar before Klyro credits it. Klyro's fee is {((opts.feeBps ?? 0) / 100).toFixed(2)}%{opts.flatUsdc ? ` + ${opts.flatUsdc} USDC` : ''}.
        </p>
      </div>
    </Panel>
  )
}

/* ------------------------------------------------------------------ activity */

type Tone = 'done' | 'moving' | 'bad' | 'idle'
type Entry = { id: string; dir: Dir; title: string; detail: string; amount: string; status: string; tone: Tone; at: string; error: string | null; links: { label: string; href: string }[]; steps?: boolean[] }

const CCTP_STATUS: Record<CrossChainStatus, [string, Tone]> = {
  awaiting_payment: ['Waiting for your payment', 'idle'],
  paid: ['Burning on Stellar', 'moving'],
  burned: ['Confirming', 'moving'],
  attested: ['Minting', 'moving'],
  completed: ['Delivered', 'done'],
  refunded: ['Refunded', 'done'],
  failed: ['Failed', 'bad'],
  expired: ['Expired', 'idle'],
  requires_attention: ['Klyro is checking', 'bad'],
}
const BRIDGE_STATUS: Record<BridgeOrder['status'], [string, Tone]> = {
  awaiting_deposit: ['Not paid', 'idle'],
  deposited: ['Payment received', 'moving'],
  processing: ['Bridging', 'moving'],
  success: ['Delivered', 'done'],
  incomplete: ['Too small, refund pending', 'bad'],
  refunding: ['Refunding', 'moving'],
  refunded: ['Refunded', 'done'],
  failed: ['Failed', 'bad'],
  expired: ['Expired', 'idle'],
}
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
const TONE_CLS: Record<Tone, string> = { done: 'text-mint', moving: 'text-warn', bad: 'text-bad', idle: 'text-faint' }

const fromCctp = (t: CrossChainTransfer): Entry => {
  const [status, tone] = CCTP_STATUS[t.status]
  return {
    id: `c-${t.id}`,
    dir: 'out',
    title: `USDC to ${t.toName}`,
    detail: `to ${short(t.recipient)} · native USDC`,
    amount: t.refund ? `+${t.refund.amount} USDC` : `−${t.amount} USDC`,
    status,
    tone,
    at: t.createdAt,
    error: t.error,
    links: [t.explorer.burn && { label: 'Burn', href: t.explorer.burn }, t.explorer.mint && { label: 'Mint', href: t.explorer.mint }].filter(Boolean) as Entry['links'],
    steps: tone === 'moving' ? [!!t.stages.paid, !!t.stages.burned, t.stages.attested, !!t.stages.minted] : undefined,
  }
}
const fromBridge = (o: BridgeOrder): Entry => {
  const [status, tone] = BRIDGE_STATUS[o.status]
  return {
    id: `b-${o.id}`,
    dir: 'out',
    title: `${o.asset} to ${o.to.symbol} on ${o.to.chainName}`,
    detail: `to ${short(o.to.recipient)} · bridge${o.status === 'success' ? '' : ` · ~${o.expectedOut} ${o.to.symbol}`}`,
    amount: o.status === 'refunded' && o.refund ? `+${o.refund.amount} ${o.asset}` : `−${o.amount} ${o.asset}`,
    status,
    tone,
    at: o.createdAt,
    error: o.error,
    links: [],
  }
}
const fromReceive = (o: ReceiveOrder): Entry => {
  const [status, tone] = IN_STATUS[o.status]
  return {
    id: `r-${o.id}`,
    dir: 'in',
    title: `${o.from.symbol} from ${o.from.chainName}`,
    detail: `${o.amount} ${o.from.symbol} · bridge`,
    amount: o.credited ? `+${o.credited} USDC` : `~${o.expectedUsdc} USDC`,
    status,
    tone,
    at: o.createdAt,
    error: o.error,
    links: [],
  }
}

function Activity() {
  const address = myAddress()!
  const [items, setItems] = useState<Entry[] | null>(null)
  const [open, setOpen] = useState<{ bridge: string[]; receive: string[] }>({ bridge: [], receive: [] })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const on = () => setTick((n) => n + 1)
    window.addEventListener(CHANGED, on)
    return () => window.removeEventListener(CHANGED, on)
  }, [])
  useEffect(() => {
    let live = true
    const none = { items: [] as never[] }
    Promise.all([crossChain.list(address).catch(() => none), bridge.list(address).catch(() => none), receiveCrypto.list(address).catch(() => none)]).then(([c, b, r]) => {
      if (!live) return
      const cctp = c.items.filter((t) => t.status !== 'awaiting_payment' || Date.parse(t.deadline) > Date.now())
      // Quotes never paid (cancelled at review) are not transfers.
      const bridged = b.items.filter((o) => o.depositTx)
      const received = r.items.filter((o) => o.status !== 'expired' || o.received)
      setItems([...cctp.map(fromCctp), ...bridged.map(fromBridge), ...received.map(fromReceive)].sort((x, y) => Date.parse(y.at) - Date.parse(x.at)).slice(0, 25))
      setOpen({ bridge: bridged.filter((o) => BRIDGE_STATUS[o.status][1] === 'moving').map((o) => o.id), receive: received.filter((o) => ['idle', 'moving'].includes(IN_STATUS[o.status][1]) && o.status !== 'expired').map((o) => o.id) })
    })
    return () => {
      live = false
    }
  }, [address, tick])
  const moving = !!items?.some((o) => o.tone === 'moving') || open.receive.length > 0
  useEffect(() => {
    if (!moving) return
    // Asking for one bridge order or deposit also moves it on, server side.
    const t = setInterval(
      () => Promise.all([...open.bridge.map((id) => bridge.get(address, id)), ...open.receive.map((id) => receiveCrypto.get(address, id))]).finally(() => setTick((n) => n + 1)),
      10_000,
    )
    return () => clearInterval(t)
  }, [moving, open, address])

  return (
    <Panel label="Cross-chain activity" aside={moving ? <span className="text-xs font-medium text-warn">Updating</span> : undefined}>
      {items === null ? (
        <div className="space-y-3 p-5">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="p-5 text-sm text-dim">Nothing yet. Money you send to or bring in from other networks shows here, with where it is until it lands.</p>
      ) : (
        <ul className="max-h-[560px] divide-y divide-line overflow-y-auto">
          {items.map((o) => {
            const Icon = o.dir === 'in' ? ArrowDownLeft : ArrowUpRight
            return (
              <li key={o.id} className="flex items-start gap-3 px-5 py-3.5">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-raise text-dim">
                  <Icon className="size-4" strokeWidth={2} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="truncate font-medium">{o.title}</p>
                    <p className={cx('shrink-0 font-mono text-xs', o.amount.startsWith('+') ? 'text-mint' : 'text-dim')}>{o.amount}</p>
                  </div>
                  <p className="truncate text-xs text-dim">
                    <span className={cx('font-medium', TONE_CLS[o.tone])}>{o.status}</span> · {ago(Date.parse(o.at))} · {o.detail}
                  </p>
                  {o.steps && (
                    <div className="mt-2 grid grid-cols-4 gap-1" aria-label="Paid, burned, attested, minted">
                      {o.steps.map((d, i) => (
                        <span key={i} className={cx('h-1 rounded-full', d ? 'bg-mint' : 'bg-raise')} />
                      ))}
                    </div>
                  )}
                  {o.error && (
                    <p className="mt-1 flex items-start gap-1.5 text-xs text-bad">
                      <TriangleAlert className="mt-0.5 size-3 shrink-0" /> {o.error}
                    </p>
                  )}
                  {o.links.length > 0 && (
                    <p className="mt-1 flex gap-3 text-xs">
                      {o.links.map((l) => (
                        <a key={l.label} className="inline-flex items-center gap-1 text-dim hover:text-fg" href={l.href} target="_blank" rel="noreferrer">
                          {l.label} <ExternalLink className="size-3" />
                        </a>
                      ))}
                    </p>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

/* ------------------------------------------------------------------ routes */

/** What works today, briefly; what doesn't yet, folded away with the reason. */
function RoutesCard() {
  const [routes, setRoutes] = useState<CrossChainRoute[] | null>(null)
  const [bridgeChains, setBridgeChains] = useState<number | null>(null)
  useEffect(() => {
    crossChain.routes().then((r) => setRoutes(r.routes.filter((x) => x.protocol === 'cctp')), () => setRoutes([]))
    bridge.options().then((o) => setBridgeChains(o.available ? new Set(o.destinations.map((d) => d.chain)).size : 0), () => setBridgeChains(0))
  }, [])
  if (!routes) return null
  const on = routes.filter((r) => r.available)
  const off = routes.filter((r) => !r.available)
  return (
    <Panel label="Routes" aside={<RouteIcon className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5 text-sm">
        {on.map((r) => (
          <p key={`${r.from}-${r.to}`} className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 font-medium">
              {nameOf(r.from)} <ArrowRight className="size-3.5 text-faint" /> {nameOf(r.to)}
            </span>
            <span className="text-xs text-dim">Native USDC · {(r.fees.klyroBps! / 100).toFixed(1)}%{r.fees.flatUsdc ? ` + ${r.fees.flatUsdc}` : ''}</span>
          </p>
        ))}
        {!!bridgeChains && (
          <p className="flex items-center justify-between gap-3">
            <span className="font-medium">Stellar ⇄ {bridgeChains} more networks</span>
            <span className="text-xs text-dim">Any listed token, by bridge</span>
          </p>
        )}
        {off.length > 0 && (
          <details className="group text-xs text-dim">
            <summary className="cursor-pointer select-none hover:text-fg">Not switched on yet ({off.length})</summary>
            <ul className="mt-2 space-y-1">
              {off.map((r) => (
                <li key={`${r.from}-${r.to}`}>
                  <span className="text-fg">{nameOf(r.to)}</span>: {r.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  )
}
