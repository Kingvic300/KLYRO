/**
 * "Top up ETH", where the network's fee is paid in the person's own coin and they have too little of it: some of their Klyro dollars become
 * that coin at their own address there, by the same bridge Send uses. `onArrived` runs once it is there, so the payment can go on.
 */
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { bridge, evmWallet, myAddress, type BridgeDestination, type EvmNetwork, type EvmPrepared } from '../lib/stellar'
import { maxSpend } from '../lib/max'
import { ownAddressFor } from '../lib/ownAddress'
import { bridgeWait } from '../lib/wait'
import { BRIDGE_CHAIN } from './PayFrom'
import { refreshChainBalances } from './ChainBalances'
import { Busy, Spin } from './Spin'
import { useStellarState } from './StellarGate'
import { reviewStellar } from './StellarReview'
import { toast } from './Toast'
import { TokenLogo } from './TokenLogo'
import { Button, cx } from './ui'

const AMOUNTS = [3, 5, 10, 25, 50]
/** The amounts to offer: the smallest that covers what is missing with room for the price and the bridge, then the next two. */
export function topUps(shortUsd: number) {
  const from = AMOUNTS.findIndex((a) => a >= shortUsd * 1.3 + 0.5)
  return from < 0 ? [Math.ceil(shortUsd * 1.3 + 0.5)] : AMOUNTS.slice(from, from + 3)
}

export function GasTopUp({ network, gas, onArrived }: { network: EvmNetwork; gas: NonNullable<EvmPrepared['preview']['gas']>; onArrived: () => void }) {
  const wallet = myAddress()!
  const { state } = useStellarState()
  const choices = topUps(gas.shortUsd ?? 0)
  const [amount, setAmount] = useState(choices[0]!)
  const [dest, setDest] = useState<(BridgeDestination & { to: string }) | null | 'off'>(null)
  const [price, setPrice] = useState<{ amountOut: string; minOut: string } | Error | null>(null)
  const [busy, setBusy] = useState(false)
  // Set once paid: what the wallet held there before, to see the new coin land.
  const [before, setBefore] = useState<number | null>(null)
  const [slow, setSlow] = useState(false)
  const coin = network.native
  const chain = BRIDGE_CHAIN[network.id] ?? network.id
  const have = state ? Number(state.balances.USDC ?? 0) : null
  const enough = have === null || Number(maxSpend(String(have), 'USDC')) >= amount * 1.005

  useEffect(() => {
    let live = true
    Promise.all([bridge.options(), ownAddressFor(chain, {})]).then(
      ([o, own]) => {
        const d = o.available ? o.destinations.find((x) => x.chain === chain && x.symbol === coin) : undefined
        if (live) setDest(d && own && own !== 'needBtc' ? { ...d, to: own.to } : 'off')
      },
      () => live && setDest('off'),
    )
    return () => {
      live = false
    }
  }, [chain, coin])

  useEffect(() => {
    setPrice(null)
    if (!dest || dest === 'off' || !enough) return
    let live = true
    bridge.preview(wallet, { asset: 'USDC', amount: String(amount), destAsset: dest.assetId, recipient: dest.to }).then((r) => live && setPrice(r.preview), (e: Error) => live && setPrice(e))
    return () => {
      live = false
    }
  }, [dest, amount, enough, wallet])

  const arrived = useRef(onArrived)
  useEffect(() => {
    arrived.current = onArrived
  })
  useEffect(() => {
    if (before === null) return
    const look = setInterval(async () => {
      const h = await evmWallet.home(wallet).catch(() => null)
      const now = h?.networks.find((n) => n.id === network.id)?.balances?.[coin]
      if (now === undefined || Number(now) <= before) return
      clearInterval(look)
      refreshChainBalances()
      toast.success(`Your ${coin} is here`, 'You can go on with your payment.')
      arrived.current()
    }, 6_000)
    const late = setTimeout(() => setSlow(true), 5 * 60_000)
    return () => {
      clearInterval(look)
      clearTimeout(late)
    }
  }, [before, wallet, network.id, coin])

  const pay = async () => {
    if (!dest || dest === 'off') return
    setBusy(true)
    try {
      const home = await evmWallet.home(wallet)
      const held = home.networks.find((n) => n.id === network.id)?.balances?.[coin]
      if (held === undefined) throw new Error(`${network.name} is not answering. Nothing was paid. Try again in a minute.`)
      const q = await bridge.quote(wallet, { asset: 'USDC', amount: String(amount), destAsset: dest.assetId, recipient: dest.to })
      // It must come to this wallet, in this coin.
      if (q.order.to.recipient.toLowerCase() !== dest.to.toLowerCase() || q.order.to.symbol !== coin || q.order.to.chain !== chain || !q.action) throw new Error('The quote does not match this top-up. Nothing was signed.')
      const sent = await reviewStellar(q.action, { requestId: q.requestId })
      if (!sent) return
      setBefore(Number(held))
      // The bridge watches for the payment itself too, so a miss here is harmless.
      await bridge.deposit(wallet, q.order.id, sent.hash).catch(() => {})
    } catch (e) {
      toast.error('Not topped up', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (before !== null)
    return (
      <div className="space-y-1 rounded-2xl border border-line p-4" role="status">
        <p className="flex items-center gap-2 font-medium">
          <Spin className="size-4" /> Your {coin} is on its way to {network.name}
        </p>
        <p className="text-xs text-dim">{slow ? 'This is taking longer than usual. You can leave this page: it is in your history, and if it can’t be done your USDC comes back.' : `Usually ${bridgeWait(chain)}. Your payment carries on here once it lands.`}</p>
      </div>
    )
  return (
    <div className="space-y-3 rounded-2xl border border-line p-4">
      <p className="flex items-center gap-2.5 font-medium">
        <TokenLogo symbol={coin} network={network.name} className="size-8" /> Top up {coin} from your Klyro balance
      </p>
      {dest === 'off' ? (
        <p className="text-xs text-dim">Top-ups are off right now. Send a little {coin} on {network.name} to your own address there, then come back.</p>
      ) : (
        <>
          <div className="flex gap-2" role="group" aria-label={`How much ${coin} to add`}>
            {choices.map((a) => (
              <button key={a} type="button" aria-pressed={a === amount} disabled={busy} onClick={() => setAmount(a)} className={cx('h-11 flex-1 rounded-xl border text-sm font-semibold', a === amount ? 'border-acid bg-acid/10' : 'border-line hover:border-line-strong')}>
                ${a}
              </button>
            ))}
          </div>
          {!enough ? (
            <p className="text-xs text-warn">
              You have {have} USDC in your Klyro balance. <Link to="/app/buy" className="font-medium underline">Buy USDC with naira</Link> first.
            </p>
          ) : price instanceof Error ? (
            <p role="alert" className="text-xs text-bad">{price.message}</p>
          ) : (
            <p className="text-xs text-dim">{price ? `${amount} USDC becomes about ${+Number(price.amountOut).toFixed(6)} ${coin}, at least ${+Number(price.minOut).toFixed(6)}, in your own ${network.name} wallet. What the fee doesn't use stays yours.` : 'Getting a price…'}</p>
          )}
          <Button variant="primary" className="w-full" disabled={busy || !enough || !price || price instanceof Error} onClick={pay}>
            {busy ? <Busy>Topping up…</Busy> : `Top up ${coin}`}
          </Button>
        </>
      )}
    </div>
  )
}
