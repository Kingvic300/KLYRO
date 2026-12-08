/**
 * Inside the Klyro Connect popup: the wallet can't cover what the app asks for, so add the
 * difference here, without leaving the app. Naira by bank transfer (USDC payments only: naira
 * buys USDC), or USDC or XLM sent from an exchange or any Stellar wallet. Watches the balance and
 * calls `onFunded` once it covers the payment.
 */
import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, Landmark, Loader2, Send } from 'lucide-react'
import { Button, CopyText, Segmented } from './ui'
import { toast } from './Toast'
import { VerifyForm, PayInDetails, naira } from '../pages/app/BuyNaira'
import { reviewStellar } from './StellarReview'
import { depositInfo, ensureSignedIn, onramp, stellar, stellarSwap, type Asset, type DepositInfo, type OnrampOrder } from '../lib/stellar'

type Opts = Awaited<ReturnType<typeof onramp.options>>

/** What this wallet holds of `asset`, in whole tokens. */
export async function balanceOf(address: string, asset: string) {
  const s = await stellar.state(address)
  return Number(s.balances?.[asset] ?? 0)
}

/**
 * The naira to ask for so that `usdc` arrives after Klyro's fee: a little extra (2%) because the
 * rate can move before the transfer lands, rounded up to ₦100, within the order limits.
 */
export function nairaFor(usdc: number, o: Opts) {
  if (!o.rate) return null
  const gross = usdc / (1 - o.feeBps / 10_000)
  const ngn = Math.ceil((gross * o.rate * 1.02) / 100) * 100
  return Math.min(Math.max(ngn, o.minNgn), o.maxNgn)
}

const SLIPPAGE_BPS = 100
/** USDC kept back when swapping USDC away: the network fee past the free transactions is paid in USDC. */
const USDC_SPARE = 0.01
const fix7 = (n: number) => (Math.floor(n * 1e7) / 1e7).toFixed(7).replace(/\.?0+$/, '')

/**
 * How much of `from` to swap so at least `need` of `to` arrives (Soroswap quotes are exact-in):
 * scale from a quote of everything spendable, then check and nudge up. Null when even all of it is short.
 */
export async function swapToCover(from: Asset, to: Asset, need: number, spendable: number) {
  if (spendable <= 0) return null
  const all = await stellarSwap.quote(from, to, fix7(spendable), SLIPPAGE_BPS)
  if (Number(all.minOut) < need) return { enough: false as const, all }
  let amount = Math.min(spendable, (spendable * need) / Number(all.minOut) * 1.01)
  for (let i = 0; i < 4; i++) {
    const q = await stellarSwap.quote(from, to, fix7(amount), SLIPPAGE_BPS)
    if (Number(q.minOut) >= need) return { enough: true as const, amount: fix7(amount), quote: q }
    if (amount >= spendable) break
    amount = Math.min(spendable, amount * 1.02)
  }
  return { enough: true as const, amount: fix7(spendable), quote: all }
}

/** `required`: what the wallet must hold of `asset` for the payment to go through. */
export function ConnectTopUp({ address, asset, required, appName, onFunded }: { address: string; asset: string; required: number; appName: string; onFunded: () => void }) {
  const [opts, setOpts] = useState<Opts | null>(null)
  const nairaOk = asset === 'USDC' && !!opts?.enabled && !!opts.rate
  const [how, setHow] = useState<'swap' | 'naira' | 'send'>('naira')
  const other: Asset = asset === 'USDC' ? 'XLM' : 'USDC'
  // What the wallet holds of the other asset, if anything: then a swap can cover the payment.
  const [otherHave, setOtherHave] = useState<number | null>(null)
  const spendable = Math.max(0, (otherHave ?? 0) - (other === 'USDC' ? USDC_SPARE : 0))
  const canSwap = (asset === 'USDC' || asset === 'XLM') && spendable > 0
  const [have, setHave] = useState<number | null>(null)
  const need = Math.max(0, required - (have ?? 0))
  const funded = useRef(onFunded)
  funded.current = onFunded

  useEffect(() => {
    onramp.options().then(setOpts, () => setOpts({ enabled: false, rate: null, xlmRate: null, feeBps: 0, minNgn: 0, maxNgn: 0 }))
  }, [])
  useEffect(() => {
    balanceOf(address, other).then(setOtherHave, () => setOtherHave(0))
  }, [address, other])
  // Holding the other asset: offer the swap first. Else naira when it can be used, else sending.
  useEffect(() => {
    if (!opts || otherHave === null) return
    setHow(canSwap ? 'swap' : nairaOk ? 'naira' : 'send')
  }, [opts, otherHave, canSwap, nairaOk])

  // Watch the balance until it covers the payment.
  useEffect(() => {
    let live = true
    const tick = async () => {
      const b = await balanceOf(address, asset).catch(() => null)
      if (!live || b === null) return
      setHave(b)
      if (b >= required - 1e-7) {
        live = false
        toast.success('Money received', `You can pay ${appName} now.`)
        funded.current()
      }
    }
    tick()
    const t = setInterval(tick, 6000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [address, asset, required, appName])

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-raise p-4">
        <p className="micro">Add to your Klyro wallet</p>
        <p className="font-display text-3xl font-semibold tabular-nums">
          {have === null ? '…' : `${+need.toFixed(7)} ${asset}`}
        </p>
        <p className="mt-1 text-xs text-dim">
          {have === null ? 'Checking your balance…' : `You have ${+have.toFixed(7)} ${asset}. The payment continues by itself once the money arrives.`}
        </p>
      </div>

      {(nairaOk || canSwap) && (
        <Segmented
          value={how}
          onChange={setHow}
          options={[
            ...(canSwap ? [{ value: 'swap' as const, label: `Swap ${other}` }] : []),
            ...(nairaOk ? [{ value: 'naira' as const, label: 'Naira' }] : []),
            { value: 'send' as const, label: `Send ${asset}` },
          ]}
        />
      )}

      {!opts || otherHave === null ? (
        <p className="flex items-center gap-2 text-sm text-dim">
          <Loader2 className="size-4 animate-spin" /> Loading…
        </p>
      ) : how === 'swap' && canSwap ? (
        have === null ? null : <SwapTopUp from={other} to={asset as Asset} need={need} spendable={spendable} />
      ) : how === 'naira' && nairaOk ? (
        have === null ? null : <NairaTopUp address={address} usdc={need} opts={opts} />
      ) : (
        <SendTopUp address={address} asset={asset} />
      )}
    </div>
  )
}

/** Verify once, then one bank transfer for about the missing USDC. */
function NairaTopUp({ address, usdc, opts }: { address: string; usdc: number; opts: Opts }) {
  const [verified, setVerified] = useState<boolean | null>(null)
  const [order, setOrder] = useState<OnrampOrder | null>(null)
  const [busy, setBusy] = useState(false)
  const ngn = nairaFor(usdc, opts)

  useEffect(() => {
    onramp.customer(address).then((r) => setVerified(!!r.customer?.verified), () => setVerified(false))
  }, [address])
  // Follow the order: the balance watcher above moves on once the USDC lands.
  useEffect(() => {
    if (!order || order.status !== 'awaiting_payment') return
    const t = setInterval(() => onramp.get(address, order.id).then((r) => setOrder(r.order), () => {}), 8000)
    return () => clearInterval(t)
  }, [address, order])

  if (verified === null)
    return (
      <p className="flex items-center gap-2 text-sm text-dim">
        <Loader2 className="size-4 animate-spin" /> Checking…
      </p>
    )
  if (!verified)
    return (
      <div className="space-y-2">
        <p className="text-sm text-dim">Naira payments need a one-time identity check.</p>
        <VerifyForm address={address} onDone={() => setVerified(true)} />
      </div>
    )
  if (order)
    return order.status === 'awaiting_payment' ? (
      <PayInDetails order={order} />
    ) : (
      <p className="flex items-center gap-2 text-sm">
        {order.status === 'failed' || order.status === 'expired' || order.status === 'refunded' ? (
          <span className="text-bad">{order.error ?? 'This top-up did not complete.'} Try again.</span>
        ) : (
          <>
            <Loader2 className="size-4 animate-spin" /> Naira received. Your USDC is on its way…
          </>
        )}
      </p>
    )
  if (!ngn) return <p className="text-sm text-dim">Naira top-ups are not available right now. Send USDC instead.</p>
  const go = async () => {
    setBusy(true)
    try {
      await ensureSignedIn()
      const r = await onramp.create(address, ngn)
      setOrder(r.order)
    } catch (e) {
      toast.error('Could not start the top-up', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm">
        Transfer about <span className="font-semibold">{naira(ngn)}</span> from your bank.
        <span className="text-dim"> That covers {+usdc.toFixed(2)} USDC at {naira(opts.rate!)} per dollar, with a little extra in case the rate moves. Anything left over stays in your wallet.</span>
      </p>
      {ngn >= opts.maxNgn && <p className="text-xs text-warn">That's the most one top-up can be ({naira(opts.maxNgn)}). You may need a second one.</p>}
      <Button variant="primary" className="w-full" disabled={busy} onClick={go}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Landmark className="size-4" />} Get bank details
      </Button>
    </div>
  )
}

/** USDC or XLM from an exchange or any Stellar wallet: Klyro's deposit address and this wallet's memo. */
function SendTopUp({ address, asset }: { address: string; asset: string }) {
  const [d, setD] = useState<DepositInfo | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    ensureSignedIn()
      .then(() => depositInfo(address))
      .then(setD, (e: Error) => setError(e.message))
  }, [address])
  if (error) return <p className="text-sm text-bad">{error}</p>
  if (!d)
    return (
      <p className="flex items-center gap-2 text-sm text-dim">
        <Loader2 className="size-4 animate-spin" /> Getting your deposit address…
      </p>
    )
  return (
    <div className="space-y-3 text-sm">
      <p className="flex items-start gap-2 text-dim">
        <Send className="mt-0.5 size-4 shrink-0" /> Send {asset} on the Stellar network from an exchange or any wallet. Include the memo, or it can't be credited to you.
      </p>
      <dl className="divide-y divide-line rounded-xl border border-line">
        <div className="space-y-1 px-3.5 py-3">
          <dt className="micro">Address</dt>
          <dd className="flex items-start gap-2">
            <span className="min-w-0 flex-1 font-mono text-xs leading-relaxed break-all">{d.address}</span>
            <CopyText value={d.address} display="" className="mt-0.5" />
          </dd>
        </div>
        <div className="space-y-1 px-3.5 py-3">
          <dt className="micro">Memo (ID)</dt>
          <dd className="flex items-center gap-2">
            <span className="min-w-0 flex-1 font-mono text-sm">{d.memo}</span>
            <CopyText value={d.memo} display="" />
          </dd>
        </div>
      </dl>
      <details className="text-xs">
        <summary className="cursor-pointer text-dim">Wallet asks for one address with no memo?</summary>
        <p className="mt-2 text-dim">Use this M address: it carries the memo inside it.</p>
        <CopyText value={d.muxed} display={`${d.muxed.slice(0, 12)}…${d.muxed.slice(-12)}`} className="mt-1 text-xs" />
      </details>
      <p className="text-xs text-dim">Only {asset} on the Stellar network is credited. Don't send from other networks.</p>
    </div>
  )
}

/** Swap some of the other asset this wallet holds into what the payment needs, in one passkey confirmation. */
function SwapTopUp({ from, to, need, spendable }: { from: Asset; to: Asset; need: number; spendable: number }) {
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof swapToCover>> | 'error' | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  useEffect(() => {
    if (need <= 0) return
    setPlan(undefined)
    swapToCover(from, to, need, spendable).then(setPlan, () => setPlan('error'))
  }, [from, to, need, spendable])

  if (plan === undefined)
    return (
      <p className="flex items-center gap-2 text-sm text-dim">
        <Loader2 className="size-4 animate-spin" /> Getting a price…
      </p>
    )
  if (plan === 'error' || plan === null) return <p className="text-sm text-dim">Swapping isn't available right now. Use another way below.</p>
  if (!plan.enough)
    return (
      <p className="text-sm text-dim">
        All your {from} ({fix7(spendable)}) swaps to about {+Number(plan.all.amountOut).toFixed(4)} {to}, which isn't enough. Add money with naira or send {to} instead, or swap it all first in the Swap page.
      </p>
    )
  const go = async () => {
    setBusy(true)
    try {
      // A fresh quote right before signing, so the minimum reflects the current price.
      const q = await stellarSwap.quote(from, to, plan.amount, SLIPPAGE_BPS)
      if (Number(q.minOut) < need) {
        setPlan(await swapToCover(from, to, need, spendable))
        return toast.info('Price moved', 'Check the new amount and try again.')
      }
      const r = await reviewStellar({ type: 'swap', from, to, amount: plan.amount, minOut: q.minOut, deadline: q.deadline })
      if (r) setSent(true)
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (sent)
    return (
      <p className="flex items-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" /> Swapped. Waiting for your {to} to show up…
      </p>
    )
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-line px-4 py-3 text-sm">
        <p>
          Swap <span className="font-semibold">{plan.amount} {from}</span> for at least <span className="font-semibold">{+Number(plan.quote.minOut).toFixed(7)} {to}</span>
        </p>
        <p className="mt-0.5 text-xs text-dim">
          About {+Number(plan.quote.amountOut).toFixed(4)} {to} at today's price through Soroswap; at most {SLIPPAGE_BPS / 100}% less if the price moves. You keep {fix7(spendable - Number(plan.amount))} {from}.
        </p>
      </div>
      <Button variant="primary" className="w-full" disabled={busy} onClick={go}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowLeftRight className="size-4" />} Swap and continue
      </Button>
      <p className="text-xs text-dim">You confirm the swap with your passkey, then confirm the payment.</p>
    </div>
  )
}
