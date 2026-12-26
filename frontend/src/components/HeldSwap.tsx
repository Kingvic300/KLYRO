/**
 * Swap a coin the wallet holds on an EVM network (MON on Monad, ETH on Base, USDC there) into USDC in the Klyro account.
 * The bridge (NEAR Intents 1Click) gives a one-time address; the EVM wallet pays it after this device checks the send;
 * refunds go back to the same EVM wallet. Klyro credits only the USDC Stellar shows arrived.
 */
import { useEffect, useState } from 'react'
import { CheckCircle2, Circle } from 'lucide-react'
import { maxSpend } from '../lib/max'
import { COINGECKO, evmWallet, market, myAddress, receiveCrypto, sendEvm, type EvmAsset, type EvmNetwork, type EvmPrepared, type ReceiveOrder, type ReceiveSource } from '../lib/stellar'
import { useStore } from '../lib/store'
import { Side } from '../pages/app/Swap'
import { Spin } from './Spin'
import { toast } from './Toast'
import { Button, Panel } from './ui'

export interface HeldCoin {
  network: EvmNetwork
  asset: EvmAsset
  symbol: string
  balance: string
  source: ReceiveSource
  from: string
}

/** Which of the three steps below an order is on. */
const AT: Partial<Record<ReceiveOrder['status'], number>> = { awaiting_deposit: 0, deposited: 1, processing: 1, received: 2 }
const TROUBLE: Partial<Record<ReceiveOrder['status'], string>> = { incomplete: 'Less arrived than expected', requires_attention: 'Klyro is checking this one' }

function Steps({ order, network }: { order: ReceiveOrder; network: string }) {
  const at = AT[order.status] ?? 0
  return (
    <div className="rounded-xl bg-raise/60 px-3.5 py-3">
      <ol className="space-y-2.5" aria-live="polite">
        {[`${order.from.symbol} sent on ${network}`, 'Swapping to USDC', 'Adding it to your balance'].map((t, i) => (
          <li key={t} className={i > at ? 'flex items-center gap-2 text-dim' : 'flex items-center gap-2 font-medium'}>
            {i < at ? <CheckCircle2 className="size-4 shrink-0 text-mint" /> : i === at ? <Spin className="size-4 shrink-0" /> : <Circle className="size-4 shrink-0" />} {t}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-dim">Usually 2 to 4 minutes in all. You can leave this page.</p>
    </div>
  )
}

export function HeldSwap({ coin, onPick, onDone }: { coin: HeldCoin; onPick: () => void; onDone: () => void }) {
  const wallet = myAddress()!
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [amount, setAmount] = useState('')
  const [usd, setUsd] = useState<number | null>(null)
  const [order, setOrder] = useState<ReceiveOrder | null>(null)
  const [review, setReview] = useState<EvmPrepared | null>(null)
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const most = Number(maxSpend(coin.balance, coin.symbol, coin.network.id))
  const want = Number(amount) || 0
  const over = want > most

  useEffect(() => {
    const id = COINGECKO[coin.symbol]
    if (id) market.prices([id]).then((p) => setUsd(p[id]?.usd ?? null), () => {})
  }, [coin.symbol])
  // Follow the swap once sent, so the steps move on their own.
  const live = sent && order && !['credited', 'refunded', 'failed', 'expired'].includes(order.status)
  useEffect(() => {
    if (!live || !order) return
    const t = setInterval(() => receiveCrypto.get(wallet, order.id).then((r) => setOrder(r.order), () => {}), 5_000)
    return () => clearInterval(t)
  }, [live, order?.id, wallet]) // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (v: string) => (setAmount(v), setReview(null), setOrder(null))
  async function prepare() {
    if (!rec) return
    setBusy(true)
    try {
      const { order: o } = await receiveCrypto.create(wallet, { sourceAsset: coin.source.assetId, amount, refundTo: coin.from })
      // What came back must be this wallet's own refund address, this amount, and an address it can pay.
      if (o.refundTo.toLowerCase() !== coin.from.toLowerCase() || Number(o.amount) !== want || !/^0x[0-9a-fA-F]{40}$/.test(o.deposit.address) || o.deposit.memo)
        throw new Error('The bridge quote did not match this wallet. Nothing was sent.')
      const p = await evmWallet.prepare({ wallet, publicKey: rec.publicKey, network: coin.network.id, to: o.deposit.address, asset: coin.asset, amount })
      setOrder(o)
      setReview(p)
    } catch (e) {
      toast.error('No price', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function confirm() {
    if (!review || !order) return
    setBusy(true)
    try {
      await sendEvm(review, { network: coin.network, to: order.deposit.address, asset: coin.asset, amount })
      setSent(true)
      setReview(null)
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
      setReview(null)
    } finally {
      setBusy(false)
    }
  }

  if (sent && order)
    return (
      <Panel label={`${coin.symbol} to USDC`}>
        <div className="space-y-4 p-5 text-sm">
          {order.status === 'credited' ? (
            <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
              <CheckCircle2 className="size-5 shrink-0" /> {order.credited ?? order.expectedUsdc} USDC is in your balance.
            </p>
          ) : order.status === 'refunded' || order.status === 'failed' || order.status === 'expired' ? (
            <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{order.error ?? `The swap did not go through. Your ${coin.symbol} goes back to your ${coin.network.name} wallet.`}</p>
          ) : TROUBLE[order.status] ? (
            <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{TROUBLE[order.status]}. {order.error}</p>
          ) : (
            <Steps order={order} network={coin.network.name} />
          )}
          <Button className="w-full" onClick={onDone}>
            New swap
          </Button>
        </div>
      </Panel>
    )

  return (
    <Panel>
      <div className="space-y-4 p-5 sm:p-7">
        <Side
          label="You pay"
          asset={coin.symbol}
          onPick={onPick}
          balance={coin.balance}
          onMax={most > 0 ? () => edit(String(most)) : undefined}
          value={
            <input
              data-amount
              value={amount}
              placeholder="0"
              onChange={(e) => edit(e.target.value.replace(/[^\d.]/g, ''))}
              inputMode="decimal"
              aria-label={`Amount of ${coin.symbol}`}
              className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none"
            />
          }
        />
        <Side
          dark
          label="You receive"
          asset="USDC"
          value={
            <span className="min-w-0 flex-1 truncate font-display text-4xl font-semibold tracking-tight">
              {order ? order.expectedUsdc : usd && want ? `≈ ${(want * usd).toFixed(2)}` : '0'}
            </span>
          }
        />
        <p className="text-xs text-dim">
          From your {coin.network.name} wallet, into your Klyro balance as USDC on Stellar. A cross-chain swap network does the swap; if it can't finish, your {coin.symbol} goes back to your {coin.network.name} wallet.
        </p>
        {over && <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{want <= Number(coin.balance) ? `Keep a little ${coin.symbol} for the network fee: swap at most ${most}.` : `You have ${coin.balance} ${coin.symbol}.`}</p>}
        {review && order ? (
          <div className="space-y-2 rounded-2xl border border-line p-4 text-sm">
            <p className="font-medium">
              Swap {amount} {coin.symbol} on {coin.network.name}
            </p>
            <p>
              You get about <b>{order.expectedUsdc} USDC</b>, at least {order.minUsdc}, after Klyro's {(order.klyroFeeBps / 100).toFixed(2)}%{Number(order.klyroFlatUsdc) ? ` + ${order.klyroFlatUsdc} USDC` : ''}.
            </p>
            <p className="text-dim">
              Network fee: {review.preview.fee.amount} {review.preview.fee.asset}. Usually takes 2 to 4 minutes.
            </p>
            {review.preview.risks.map((r) => (
              <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
                {r.title}: {r.explain}
              </p>
            ))}
            <p className="text-xs text-dim">Once sent, this can't be cancelled. Your Klyro spending limits and lock do not apply on {coin.network.name}.</p>
            <div className="flex gap-2">
              <Button variant="quiet" disabled={busy} onClick={() => (setReview(null), setOrder(null))}>
                Cancel
              </Button>
              <Button variant="primary" className="flex-1" disabled={busy || review.blocked} onClick={confirm}>
                {busy && <Spin className="size-4" />}
                {review.blocked ? 'Blocked' : 'Confirm with fingerprint or face'}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="primary" className="h-13 w-full text-base" disabled={busy || !rec || rec.kind === 'browser' || !(want > 0) || over} onClick={prepare}>
            {busy ? 'Getting a price…' : 'Review swap'}
          </Button>
        )}
        {rec?.kind === 'browser' && <p className="text-xs text-dim">Swapping from {coin.network.name} needs fingerprint or face sign-in. This device uses a browser key.</p>}
      </div>
    </Panel>
  )
}
