/**
 * Cross-chain: send USDC from Stellar to Base by Circle CCTP (native USDC, through Klyro), every
 * route Klyro knows and why each is or isn't available, transfer tracking stage by stage, and the
 * NEAR Intents bridge for other chains.
 */
import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowRight, Check, CircleDot, ExternalLink, Loader2, Route as RouteIcon, Send, TriangleAlert } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { Button, Empty, Field, PageHead, Panel, SkeletonPanel, ago, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { crossChain, evm, myAddress, short, type CrossChainRoute, type CrossChainStatus, type CrossChainTransfer } from '../../lib/stellar'
import { Bridge } from './Chains'

const NAME: Record<string, string> = { stellar: 'Stellar', base: 'Base', eth: 'Ethereum', arb: 'Arbitrum', sol: 'Solana', sui: 'Sui', starknet: 'Starknet' }
const OPEN: CrossChainStatus[] = ['awaiting_payment', 'paid', 'burned', 'attested']

export default function CrossChainPage() {
  return (
    <>
      <PageHead title="Cross-chain">
        Move USDC between networks. Stellar to Base goes through Circle's CCTP: the USDC is burned on Stellar and Circle's own USDC is minted on Base, never a wrapped copy. Every other chain goes through the
        NEAR Intents bridge, labelled as such.
      </PageHead>
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        <SendToBase />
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

function SendToBase() {
  const address = myAddress()
  const mine = useBaseAddress()
  const [route, setRoute] = useState<CrossChainRoute | null | 'failed'>(null)
  const [amount, setAmount] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [items, setItems] = useState<CrossChainTransfer[] | null>(null)

  const load = () => {
    if (address) crossChain.list(address).then((r) => setItems(r.items.filter((t) => t.status !== 'awaiting_payment' || Date.parse(t.deadline) > Date.now())), () => setItems([]))
  }
  useEffect(() => {
    crossChain.routes().then((r) => setRoute(r.routes.find((x) => x.protocol === 'cctp' && x.from === 'stellar' && x.to === 'base') ?? 'failed'), () => setRoute('failed'))
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  // Follow transfers in flight.
  const live = (items ?? []).some((t) => OPEN.includes(t.status) && t.status !== 'awaiting_payment')
  useEffect(() => {
    if (!live) return
    const t = setInterval(load, 10_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])

  if (!address || route === 'failed') return null
  if (!route) return <SkeletonPanel className="lg:col-span-3" rows={4} />

  const okAmount = /^\d{1,9}(\.\d{1,6})?$/.test(amount) && route.limits && Number(amount) >= route.limits.minUsdc && Number(amount) <= route.limits.maxUsdc
  const okTo = /^0x[0-9a-fA-F]{40}$/.test(to.trim())
  // The fee, as the server computes it: basis points, rounded up to 6 decimals.
  const fee = okAmount && route.fees.klyroBps != null ? Math.ceil((Number(amount) * route.fees.klyroBps) / 10_000 * 1e6) / 1e6 : null
  const send = async () => {
    setBusy(true)
    try {
      const r = await crossChain.create(address, { to: 'base', recipient: to.trim(), amount })
      const sent = await reviewStellar(r.action, { requestId: r.requestId })
      if (!sent) return
      toast.success('On its way to Base', `${amount} USDC: Klyro burns it on Stellar now, and it is minted on Base once Circle attests.`)
      setAmount('')
      load()
    } catch (e) {
      toast.error('Not sent', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel className="lg:col-span-3" label="Send USDC to Base · Circle CCTP" aside={<Send className="size-3.5 text-dim" />}>
      <div className="grid gap-5 p-5 md:grid-cols-2">
        {route.available ? (
          <div className="space-y-3">
            <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="USDC" hint={route.limits ? `${route.limits.minUsdc} to ${route.limits.maxUsdc.toLocaleString()} USDC, up to 6 decimals.` : undefined} />
            <Field
              label="Base address"
              placeholder="0x…"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              hint={
                mine && to.trim().toLowerCase() !== mine.toLowerCase() ? (
                  <button type="button" className="text-acid-ink underline-offset-2 hover:underline" onClick={() => setTo(mine)}>
                    Use my Klyro Base wallet ({short(mine)})
                  </button>
                ) : to && !okTo ? (
                  <span className="text-bad">A Base address is 0x and 40 hex characters.</span>
                ) : undefined
              }
            />
            {/* The whole route, before anything is signed. */}
            <dl className="divide-y divide-line rounded-2xl border border-line text-sm">
              <Line k="Route" v={<span className="inline-flex items-center gap-1.5">Stellar <ArrowRight className="size-3.5 text-faint" /> Base</span>} />
              <Line k="You send" v={okAmount ? `${amount} USDC` : '—'} />
              <Line k="Klyro fee" v={fee != null ? `${fee} USDC (${(route.fees.klyroBps! / 100).toFixed(2)}%)` : '—'} />
              <Line k="Circle fee" v={`${route.fees.protocol} (standard transfer)`} />
              <Line k="Network fees" v={route.fees.network} />
              <Line k="Arrives" v={okAmount ? `${amount} USDC on Base, Circle's native USDC` : '—'} />
              <Line k="Time" v={<span className="text-dim">{route.etaNote}</span>} />
            </dl>
            <Button variant="primary" className="w-full" disabled={busy || !okAmount || !okTo} onClick={send}>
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
  { key: 'minted', label: 'Minted on Base' },
]
const TONE: Record<CrossChainStatus, { label: string; cls: string }> = {
  awaiting_payment: { label: 'Waiting for your payment', cls: 'bg-raise text-dim' },
  paid: { label: 'Burning', cls: 'bg-warn/15 text-warn' },
  burned: { label: 'Waiting for Circle', cls: 'bg-warn/15 text-warn' },
  attested: { label: 'Minting on Base', cls: 'bg-warn/15 text-warn' },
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
          A transfer shows every stage here, from your payment to the mint on Base.
        </Empty>
      ) : (
        items.slice(0, 6).map((t) => {
          const done = STAGES.map((s) => !!t.stages[s.key])
          return (
            <div key={t.id} className="space-y-2 rounded-xl border border-line px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">
                  <span className="font-mono">{t.amount}</span> USDC → Base
                </p>
                <span className={cx('rounded-full px-2 py-0.5 text-xs font-medium', TONE[t.status].cls)}>{TONE[t.status].label}</span>
              </div>
              {/* The stages, in order: never "completed" before the mint on Base. */}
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
