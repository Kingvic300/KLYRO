/**
 * Cross-chain: send USDC from Stellar to EVM chains by Circle CCTP (native USDC, through Klyro), every
 * route Klyro knows and why each is or isn't available, transfer tracking stage by stage, and the
 * NEAR Intents bridge for other chains.
 */
import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowDownToLine, ArrowRight, Check, CircleDot, ExternalLink, Loader2, Route as RouteIcon, Send, TriangleAlert } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { Button, CopyText, Empty, Field, PageHead, Panel, SkeletonPanel, ago, cx } from '../../components/ui'
import { QrCode } from '../../components/QrCode'
import { Select } from '../../components/Select'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { crossChain, evm, myAddress, receiveCrypto, short, type CrossChainRoute, type CrossChainStatus, type CrossChainTransfer, type ReceiveOrder, type ReceiveSource, type ReceiveStatus } from '../../lib/stellar'
import { Bridge } from './Chains'

const NAME: Record<string, string> = { stellar: 'Stellar', base: 'Base', ethereum: 'Ethereum', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', avalanche: 'Avalanche', unichain: 'Unichain', linea: 'Linea', sonic: 'Sonic', evm: 'Other chains', eth: 'Ethereum', arb: 'Arbitrum', op: 'Optimism', pol: 'Polygon', bsc: 'BNB Chain', avax: 'Avalanche', btc: 'Bitcoin', tron: 'Tron', ton: 'TON', aptos: 'Aptos', sol: 'Solana', sui: 'Sui', starknet: 'Starknet' }
const OPEN: CrossChainStatus[] = ['awaiting_payment', 'paid', 'burned', 'attested']

export default function CrossChainPage() {
  return (
    <>
      <PageHead title="Cross-chain">
        Move money between networks. USDC to Ethereum, Base, Arbitrum, Optimism, Polygon, Avalanche, Unichain, Linea and Sonic goes through Circle's CCTP: it is burned on Stellar and Circle's own USDC is minted there, never a wrapped copy. Bitcoin, USDT and every other chain go
        through the NEAR Intents bridge, labelled as such.
      </PageHead>
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        <SendCctp />
        <ReceiveCrypto />
        <Routes />
        <Bridge />
      </motion.div>
    </>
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

/** Send USDC from Stellar to any EVM chain Circle's CCTP reaches from Stellar. */
function SendCctp() {
  const address = myAddress()
  const mine = useBaseAddress()
  const [routes, setRoutes] = useState<CrossChainRoute[] | null | 'failed'>(null)
  const [dest, setDest] = useState('base')
  const [amount, setAmount] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [items, setItems] = useState<CrossChainTransfer[] | null>(null)
  // The destination's gas in USDC right now; null while loading, an Error when it can't be quoted.
  const [gas, setGas] = useState<string | null | Error>(null)

  const load = () => {
    if (address) crossChain.list(address).then((r) => setItems(r.items.filter((t) => t.status !== 'awaiting_payment' || Date.parse(t.deadline) > Date.now())), () => setItems([]))
  }
  useEffect(() => {
    crossChain.routes().then((r) => {
      const cctp = r.routes.filter((x) => x.protocol === 'cctp' && x.from === 'stellar')
      setRoutes(cctp.length ? cctp : 'failed')
      // Start on Base, else the first chain that is switched on.
      setDest((d) => (cctp.find((x) => x.to === d && x.available) ? d : (cctp.find((x) => x.available)?.to ?? d)))
    }, () => setRoutes('failed'))
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  const route = Array.isArray(routes) ? routes.find((x) => x.to === dest) : undefined
  useEffect(() => {
    if (!route?.available) return
    setGas(null)
    crossChain.fee(dest).then((r) => setGas(r.networkFee), (e) => setGas(e as Error))
  }, [dest, route?.available])
  // Follow transfers in flight.
  const live = (items ?? []).some((t) => OPEN.includes(t.status) && t.status !== 'awaiting_payment')
  useEffect(() => {
    if (!live) return
    const t = setInterval(load, 10_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])

  if (!address || routes === 'failed') return null
  if (!routes || !route) return <SkeletonPanel className="lg:col-span-3" rows={4} />

  const name = NAME[dest] ?? dest
  const on = routes.filter((x) => x.available)
  const okAmount = /^\d{1,9}(\.\d{1,6})?$/.test(amount) && route.limits && Number(amount) >= route.limits.minUsdc && Number(amount) <= route.limits.maxUsdc
  const okTo = /^0x[0-9a-fA-F]{40}$/.test(to.trim())
  // As the server computes them: basis points rounded up to 6 decimals, plus the destination's gas.
  const flat = route.fees.flatUsdc ?? 0
  const fee = okAmount && route.fees.klyroBps != null ? +(Math.ceil(((Number(amount) * route.fees.klyroBps) / 10_000) * 1e6) / 1e6 + flat).toFixed(6) : null
  const gasFee = typeof gas === 'string' ? Number(gas) : null
  const total = fee != null && gasFee != null ? +(Number(amount) + fee + gasFee).toFixed(6) : null
  const send = async () => {
    setBusy(true)
    try {
      const r = await crossChain.create(address, { to: dest, recipient: to.trim(), amount })
      const sent = await reviewStellar(r.action, { requestId: r.requestId })
      if (!sent) return
      toast.success(`On its way to ${name}`, `${amount} USDC: Klyro burns it on Stellar now, and it is minted on ${name} once Circle attests.`)
      setAmount('')
      load()
    } catch (e) {
      toast.error('Not sent', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel className="lg:col-span-3" label="Send USDC to another chain · Circle CCTP" aside={<Send className="size-3.5 text-dim" />}>
      <div className="grid gap-5 p-5 md:grid-cols-2">
        {on.length ? (
          <div className="space-y-3">
            <Select label="To" value={dest} onChange={setDest} options={on.map((x) => ({ value: x.to, label: NAME[x.to] ?? x.to }))} />
            <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="USDC" hint={route.limits ? `${route.limits.minUsdc} to ${route.limits.maxUsdc.toLocaleString()} USDC, up to 6 decimals.` : undefined} />
            <Field
              label={`${name} address`}
              placeholder="0x…"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              hint={
                dest === 'base' && mine && to.trim().toLowerCase() !== mine.toLowerCase() ? (
                  <button type="button" className="text-acid-ink underline-offset-2 hover:underline" onClick={() => setTo(mine)}>
                    Use my Klyro Base wallet ({short(mine)})
                  </button>
                ) : to && !okTo ? (
                  <span className="text-bad">An address on {name} is 0x and 40 hex characters.</span>
                ) : undefined
              }
            />
            {/* The whole route, before anything is signed. */}
            <dl className="divide-y divide-line rounded-2xl border border-line text-sm">
              <Line k="Route" v={<span className="inline-flex items-center gap-1.5">Stellar <ArrowRight className="size-3.5 text-faint" /> {name}</span>} />
              <Line k="Arrives" v={okAmount ? `${amount} USDC on ${name}, Circle's native USDC` : '—'} />
              <Line k="Klyro fee" v={fee != null ? `${fee} USDC (${(route.fees.klyroBps! / 100).toFixed(2)}%${flat ? ` + ${flat}` : ''})` : '—'} />
              <Line k={`${name} gas`} v={gas instanceof Error ? <span className="text-bad">{gas.message}</span> : gas == null ? <Loader2 className="ml-auto size-4 animate-spin text-dim" /> : `${gas} USDC, live`} />
              <Line k="Circle fee" v={`${route.fees.protocol} (standard transfer)`} />
              <Line k="You pay" v={total != null ? <span className="font-mono">{total} USDC</span> : '—'} />
              <Line k="Time" v={<span className="text-dim">{route.etaNote}</span>} />
            </dl>
            <Button variant="primary" className="w-full" disabled={busy || !okAmount || !okTo || typeof gas !== 'string'} onClick={send}>
              {busy ? 'Working…' : 'Review and send'}
            </Button>
            <p className="text-xs text-dim">Your passkey signs a normal payment to Klyro, so your limits, approved addresses and lock still apply. Klyro burns it on Stellar within seconds. If the burn can't go out, you get everything back.</p>
          </div>
        ) : (
          <div className="space-y-2 text-sm">
            <p className="font-medium">Not available on this Klyro server</p>
            <p className="text-dim">{route.reason}</p>
          </div>
        )}
        <Transfers items={items} />
      </div>
    </Panel>
  )
}

const Line = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div className="flex items-start justify-between gap-4 px-4 py-2.5">
    <dt className="shrink-0 text-dim">{k}</dt>
    <dd className="min-w-0 text-right font-medium">{v}</dd>
  </div>
)

const STAGES: { key: keyof CrossChainTransfer['stages']; label: string }[] = [
  { key: 'paid', label: 'Paid' },
  { key: 'burned', label: 'Burned on Stellar' },
  { key: 'attested', label: 'Circle attested' },
  { key: 'minted', label: 'Minted' },
]
const TONE: Record<CrossChainStatus, { label: string; cls: string }> = {
  awaiting_payment: { label: 'Waiting for your payment', cls: 'bg-raise text-dim' },
  paid: { label: 'Burning', cls: 'bg-warn/15 text-warn' },
  burned: { label: 'Waiting for Circle', cls: 'bg-warn/15 text-warn' },
  attested: { label: 'Minting', cls: 'bg-warn/15 text-warn' },
  completed: { label: 'Completed', cls: 'bg-mint/15 text-mint' },
  refunded: { label: 'Refunded', cls: 'bg-raise text-fg' },
  failed: { label: 'Failed', cls: 'bg-bad/15 text-bad' },
  expired: { label: 'Expired', cls: 'bg-raise text-faint' },
  requires_attention: { label: 'Klyro is checking', cls: 'bg-bad/15 text-bad' },
}

function Transfers({ items }: { items: CrossChainTransfer[] | null }) {
  if (!items) return <div className="grid place-items-center text-dim"><Loader2 className="size-4 animate-spin" /></div>
  return (
    <div className="space-y-2 text-sm">
      <p className="micro">Your transfers</p>
      {items.length === 0 ? (
        <Empty icon={<RouteIcon className="size-5" />} title="No transfers yet">
          A transfer shows every stage here, from your payment to the mint on the other chain.
        </Empty>
      ) : (
        items.slice(0, 6).map((t) => {
          const done = STAGES.map((s) => !!t.stages[s.key])
          return (
            <div key={t.id} className="space-y-2 rounded-xl border border-line px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">
                  <span className="font-mono">{t.amount}</span> USDC → {t.toName}
                </p>
                <span className={cx('rounded-full px-2 py-0.5 text-xs font-medium', TONE[t.status].cls)}>{TONE[t.status].label}</span>
              </div>
              {/* The stages, in order: never "completed" before the mint on the destination. */}
              <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px]">
                {STAGES.map((s, i) => (
                  <li key={s.key} className={cx('inline-flex items-center gap-1', done[i] ? 'text-fg' : 'text-faint')}>
                    {done[i] ? <Check className="size-3 text-mint" /> : <CircleDot className="size-3" />}
                    {s.label}
                    {i < STAGES.length - 1 && <ArrowRight className="size-3 text-faint" />}
                  </li>
                ))}
              </ol>
              <p className="truncate font-mono text-xs text-dim">
                to {short(t.recipient)} · {ago(Date.parse(t.createdAt))}
              </p>
              {t.refund && <p className="text-xs">Refunded {t.refund.amount} USDC to your account.</p>}
              {t.error && (
                <p className="flex items-start gap-1.5 text-xs text-bad">
                  <TriangleAlert className="mt-0.5 size-3 shrink-0" /> {t.error}
                </p>
              )}
              <div className="flex gap-3 text-xs">
                {t.explorer.burn && (
                  <a className="inline-flex items-center gap-1 text-dim hover:text-fg" href={t.explorer.burn} target="_blank" rel="noreferrer">
                    Burn <ExternalLink className="size-3" />
                  </a>
                )}
                {t.explorer.mint && (
                  <a className="inline-flex items-center gap-1 text-dim hover:text-fg" href={t.explorer.mint} target="_blank" rel="noreferrer">
                    Mint <ExternalLink className="size-3" />
                  </a>
                )}
              </div>
            </div>
          )
        })
      )}
    </div>
  )
}

function Routes() {
  const [routes, setRoutes] = useState<CrossChainRoute[] | null>(null)
  useEffect(() => {
    crossChain.routes().then((r) => setRoutes(r.routes), () => setRoutes([]))
  }, [])
  if (!routes) return <SkeletonPanel className="lg:col-span-3" rows={3} />
  return (
    <Panel className="lg:col-span-3" label="Routes" aside={<RouteIcon className="size-3.5 text-dim" />}>
      <ul className="divide-y divide-line">
        {routes.map((r) => (
          <li key={`${r.protocol}-${r.from}-${r.to}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm">
            <span className="inline-flex items-center gap-1.5 font-medium">
              {NAME[r.from] ?? r.from} <ArrowRight className="size-3.5 text-faint" /> {NAME[r.to] ?? r.to}
            </span>
            <span className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-raise px-2 py-0.5">{r.protocol === 'cctp' ? 'Circle CCTP' : 'NEAR Intents bridge'}</span>
              <span className={cx('rounded-full px-2 py-0.5', r.nativeUsdc ? 'bg-mint/15 text-mint' : 'bg-raise text-dim')}>{r.nativeUsdc ? 'Native USDC' : 'Token per quote'}</span>
              <span className={cx('rounded-full px-2 py-0.5', r.available ? 'bg-acid/15 text-acid-ink' : 'bg-raise text-faint')}>{r.available ? 'Available' : 'Unavailable'}</span>
            </span>
            {!r.available && r.reason && <p className="w-full text-xs text-dim">{r.reason}</p>}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

const IN_TONE: Record<ReceiveStatus, { label: string; cls: string }> = {
  awaiting_deposit: { label: 'Waiting for the deposit', cls: 'bg-raise text-dim' },
  deposited: { label: 'Deposit seen', cls: 'bg-warn/15 text-warn' },
  processing: { label: 'Swapping', cls: 'bg-warn/15 text-warn' },
  incomplete: { label: 'Not enough arrived', cls: 'bg-bad/15 text-bad' },
  received: { label: 'Crediting', cls: 'bg-warn/15 text-warn' },
  credited: { label: 'Received', cls: 'bg-mint/15 text-mint' },
  refunded: { label: 'Refunded to sender', cls: 'bg-raise text-fg' },
  failed: { label: 'Failed', cls: 'bg-bad/15 text-bad' },
  expired: { label: 'Expired', cls: 'bg-raise text-faint' },
  requires_attention: { label: 'Klyro is checking', cls: 'bg-bad/15 text-bad' },
}
const IN_OPEN: ReceiveStatus[] = ['awaiting_deposit', 'deposited', 'processing', 'incomplete', 'received']
/** What a wallet should scan: a BIP-21 link for Bitcoin (address and amount), the address elsewhere. */
const payUri = (o: ReceiveOrder) => (o.from.chain === 'btc' ? `bitcoin:${o.deposit.address}?amount=${o.amount}` : o.deposit.address)

/** Receive BTC, USDT or USDC from another chain; it arrives as USDC in this account. */
function ReceiveCrypto() {
  const address = myAddress()
  const [opts, setOpts] = useState<{ available: boolean; reason?: string; sources: ReceiveSource[]; feeBps?: number; flatUsdc?: number } | null | 'failed'>(null)
  const [src, setSrc] = useState('')
  const [amount, setAmount] = useState('')
  const [refund, setRefund] = useState('')
  const [busy, setBusy] = useState(false)
  const [items, setItems] = useState<ReceiveOrder[]>([])
  const [shown, setShown] = useState<string | null>(null)
  const load = () => {
    if (address) receiveCrypto.list(address).then((r) => setItems(r.items), () => {})
  }
  useEffect(() => {
    receiveCrypto.options().then((o) => (setOpts(o), setSrc((s) => s || o.sources[0]?.assetId || '')), () => setOpts('failed'))
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  const open = items.filter((o) => IN_OPEN.includes(o.status))
  useEffect(() => {
    if (!address || !open.length) return
    // Asking for one order also moves it on, server side.
    const t = setInterval(() => Promise.all(open.map((o) => receiveCrypto.get(address, o.id))).then(load, () => {}), 15_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, open.map((o) => o.id + o.status).join()])

  if (!address || opts === 'failed') return null
  if (!opts) return <SkeletonPanel className="lg:col-span-3" rows={3} />
  const label = 'Receive BTC or USDT from another chain'
  if (!opts.available)
    return (
      <Panel className="lg:col-span-3" label={label} aside={<ArrowDownToLine className="size-3.5 text-dim" />}>
        <p className="p-5 text-sm text-dim">{opts.reason}</p>
      </Panel>
    )
  const s = opts.sources.find((x) => x.assetId === src)
  const current = shown === 'new' ? undefined : (items.find((o) => o.id === shown) ?? open.find((o) => o.status === 'awaiting_deposit'))
  const go = async () => {
    setBusy(true)
    try {
      const r = await receiveCrypto.create(address, { sourceAsset: src, amount: amount.trim(), refundTo: refund.trim() })
      setShown(r.order.id)
      setItems((x) => [r.order, ...x])
      setAmount('')
    } catch (e) {
      toast.error('No deposit address', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel className="lg:col-span-3" label={label} aside={<ArrowDownToLine className="size-3.5 text-dim" />}>
      <div className="grid gap-5 p-5 md:grid-cols-2">
        {current && current.status === 'awaiting_deposit' ? (
          <div className="space-y-3">
            <p className="text-sm">
              Send exactly{' '}
              <span className="font-mono font-semibold">
                {current.amount} {current.from.symbol}
              </span>{' '}
              on <b>{current.from.chainName}</b> to:
            </p>
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-line p-4 sm:flex-row sm:items-start">
              <QrCode url={payUri(current)} />
              <div className="w-full min-w-0 space-y-2 text-sm">
                <p className="break-all font-mono text-xs">{current.deposit.address}</p>
                <CopyText value={current.deposit.address} display="Copy address" className="text-xs" />
                {current.deposit.memo && (
                  <p className="text-xs">
                    Memo, required: <CopyText value={current.deposit.memo} className="font-mono" />
                  </p>
                )}
                <p className="text-xs text-dim">
                  About <span className="font-mono">{current.expectedUsdc}</span> USDC arrives, at least <span className="font-mono">{current.minUsdc}</span>, less Klyro's {(current.klyroFeeBps / 100).toFixed(2)}%{Number(current.klyroFlatUsdc) ? ` + ${current.klyroFlatUsdc} USDC` : ''}.
                </p>
                <p className="text-xs text-dim">Use this address once, before {new Date(current.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>
              </div>
            </div>
            <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
              <TriangleAlert className="size-4 shrink-0" /> Only {current.from.symbol} on {current.from.chainName}. Another token or network is lost or refunded to {short(current.refundTo)}, not to Klyro.
            </p>
            <Button className="w-full" onClick={() => setShown('new')}>
              New deposit address
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <Select label="Send from" value={src} onChange={setSrc} options={opts.sources.map((x) => ({ value: x.assetId, label: `${x.symbol} on ${x.chainName}` }))} />
            <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix={s?.symbol} hint="The bridge sets a minimum; it currently asks for about $100." />
            <Field
              label={`Your ${s?.chainName ?? ''} address, for refunds`}
              placeholder={s?.chain === 'btc' ? 'bc1…' : s?.chain === 'tron' ? 'T…' : 'Your address there'}
              value={refund}
              onChange={(e) => setRefund(e.target.value)}
              hint="If the swap can't complete, the bridge sends it back here. Use an address you control, not an exchange deposit address."
            />
            <Button variant="primary" className="w-full" disabled={busy || !s || !(Number(amount) > 0) || refund.trim().length < 20} onClick={go}>
              {busy ? 'Getting an address…' : 'Get deposit address'}
            </Button>
            <p className="text-xs text-dim">
              Through NEAR Intents, a swap network, not Circle. It arrives as USDC in this account, checked on Stellar before Klyro credits it. Klyro's fee is {((opts.feeBps ?? 0) / 100).toFixed(2)}%{opts.flatUsdc ? ` + ${opts.flatUsdc} USDC` : ''}.
            </p>
          </div>
        )}
        <div className="space-y-2 text-sm">
          <p className="micro">Received from other chains</p>
          {items.length === 0 && <p className="text-dim">None yet.</p>}
          {items.slice(0, 6).map((o) => (
            <button key={o.id} onClick={() => setShown(o.id)} className={cx('block w-full rounded-xl border px-4 py-3 text-left', o.id === current?.id ? 'border-line-strong' : 'border-line hover:border-line-strong')}>
              <span className="flex items-center justify-between gap-3">
                <span className="font-medium">
                  <span className="font-mono">{o.amount}</span> {o.from.symbol} · {o.from.chainName}
                </span>
                <span className={cx('rounded-full px-2 py-0.5 text-xs font-medium', IN_TONE[o.status].cls)}>{IN_TONE[o.status].label}</span>
              </span>
              <span className="block text-xs text-dim">
                {o.credited ? `${o.credited} USDC credited` : `~${o.expectedUsdc} USDC`} · {ago(Date.parse(o.createdAt))}
              </span>
              {o.error && <span className="block text-xs text-bad">{o.error}</span>}
            </button>
          ))}
        </div>
      </div>
    </Panel>
  )
}
