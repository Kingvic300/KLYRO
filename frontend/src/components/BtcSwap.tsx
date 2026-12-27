/**
 * Swap Bitcoin from the wallet's own address (its key comes from the passkey, on this device) into USDC in the
 * Klyro account. The bridge (NEAR Intents 1Click) gives a one-time Bitcoin address; this device builds and signs
 * the send to it after the person checks the amount and fee. Refunds go back to the same Bitcoin address.
 */
import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { btcWalletKey } from '../lib/backupPasskey'
import { btcDevice } from '../lib/btc'
import { buildSend, planSend, SendError } from '../lib/btcSend'
import { explainPasskeyError } from '../lib/passkey'
import { btc, COINGECKO, market, myAddress, receiveCrypto, type ReceiveOrder, type ReceiveSource } from '../lib/stellar'
import { useStore } from '../lib/store'
import { Side } from '../pages/app/Swap'
import { bridgeWait } from '../lib/wait'
import { Busy, Spin } from './Spin'
import { SwapSteps } from './SwapSteps'
import { Button, Panel } from './ui'

const SATS = 100_000_000
const toSats = (t: string) => (/^\d*\.?\d{0,8}$/.test(t.trim()) && Number(t) > 0 ? Math.round(Number(t) * SATS) : null)
const btcText = (sats: number) => (sats / SATS).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
type Info = Awaited<ReturnType<typeof btc.sendInfo>>

/** `all`: every confirmed coin goes, the network fee out of it, so nothing is left. */
export function BtcSwap({ from, source, all = false, onPick, onDone }: { all?: boolean; from: string; source: ReceiveSource; onPick: () => void; onDone: () => void }) {
  const wallet = myAddress()!
  const account = useStore((s) => s.account)!
  const [info, setInfo] = useState<Info | null>(null)
  const [amount, setAmount] = useState('')
  const [usd, setUsd] = useState<number | null>(null)
  const [order, setOrder] = useState<ReceiveOrder | null>(null)
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const device = btcDevice()

  useEffect(() => {
    btc.sendInfo(wallet).then(setInfo, (e: Error) => setError(e.message))
    market.prices([COINGECKO.BTC!]).then((p) => setUsd(p[COINGECKO.BTC!]?.usd ?? null), () => {})
  }, [wallet])
  const live = sent && order && !['credited', 'refunded', 'failed', 'expired'].includes(order.status)
  useEffect(() => {
    if (!live || !order) return
    const t = setInterval(() => receiveCrypto.get(wallet, order.id).then((r) => setOrder(r.order), () => {}), 20_000)
    return () => clearInterval(t)
  }, [live, order?.id, wallet]) // eslint-disable-line react-hooks/exhaustive-deps

  const rate = info?.fees.normal ?? 0
  const confirmed = info?.utxos.filter((u) => u.confirmed).reduce((n, u) => n + u.value, 0) ?? 0
  // What the send would cost, or why it can't be made, before anything is asked of the bridge.
  const typed = toSats(amount)
  const plan = useMemo(() => {
    if (!info || !rate || !(typed || all)) return null
    try {
      return planSend(info.utxos, typed ?? 0, rate, all)
    } catch (e) {
      return e instanceof SendError ? { error: e.message } : null
    }
  }, [info, rate, typed, all])
  const planOk = plan && !('error' in plan) ? plan : null
  const sats = all ? (planOk?.send ?? null) : typed
  const edit = (v: string) => (setAmount(v), setOrder(null), setError(''))

  async function review() {
    setBusy(true)
    setError('')
    try {
      const { order: o } = await receiveCrypto.create(wallet, { sourceAsset: source.assetId, amount: btcText(sats!), refundTo: from })
      if (o.refundTo !== from || toSats(o.amount) !== sats || o.deposit.memo) throw new Error('The bridge quote did not match this wallet. Nothing was sent.')
      setOrder(o)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function confirm() {
    if (!order || !info || !sats) return
    setBusy(true)
    setError('')
    let key: Uint8Array | null = null
    try {
      key = await btcWalletKey(account.passkey, from)
      const b = buildSend({ key, from, to: order.deposit.address, sats, feeRate: rate, utxos: info.utxos, sweep: all })
      await btc.broadcast(wallet, b.hex, order.id)
      setSent(true)
    } catch (e) {
      const cancelled = e instanceof Error && ['NotAllowedError', 'AbortError'].includes(e.name)
      setError(cancelled ? explainPasskeyError(e).title : e instanceof Error ? e.message : 'Could not send.')
    } finally {
      key?.fill(0)
      setBusy(false)
    }
  }

  if (sent && order)
    return (
      <Panel label="BTC to USDC">
        <div className="space-y-4 p-5 text-sm">
          {order.status === 'credited' ? (
            <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
              <CheckCircle2 className="size-5 shrink-0" /> {order.credited ?? order.expectedUsdc} USDC is in your balance.
            </p>
          ) : order.status === 'refunded' || order.status === 'failed' || order.status === 'expired' ? (
            <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{order.error ?? 'The swap did not go through. Your Bitcoin goes back to your Bitcoin address.'}</p>
          ) : order.status === 'incomplete' || order.status === 'requires_attention' ? (
            <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{order.status === 'incomplete' ? 'Less arrived than expected' : 'Klyro is checking this one'}. {order.error}</p>
          ) : (
            <SwapSteps
              steps={['BTC sent, waiting for Bitcoin to confirm it', 'Swapping to USDC', 'Adding it to your balance']}
              at={order.status === 'received' ? 2 : order.status === 'processing' ? 1 : 0}
              wait={bridgeWait('btc')}
            />
          )}
          <Button className="w-full" onClick={onDone}>
            {all ? 'Continue' : 'New swap'}
          </Button>
        </div>
      </Panel>
    )

  return (
    <Panel>
      <div className="space-y-4 p-5 sm:p-7">
        <Side
          label="You pay"
          asset="BTC"
          onPick={onPick}
          balance={info ? btcText(confirmed) || '0' : undefined}
          value={
            <input
              data-amount
              value={all ? (sats ? btcText(sats) : '') : amount}
              readOnly={all}
              placeholder="0"
              onChange={(e) => edit(e.target.value.replace(/[^\d.]/g, ''))}
              inputMode="decimal"
              aria-label="Amount of BTC"
              className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none"
            />
          }
        />
        <Side dark label="You receive" asset="USDC" value={<span className="min-w-0 flex-1 truncate font-display text-4xl font-semibold tracking-tight">{order ? order.expectedUsdc : usd && sats ? `≈ ${((sats / SATS) * usd).toFixed(2)}` : '0'}</span>} />
        <p className="text-xs text-dim">From your Bitcoin address, into your Klyro balance as USDC on Stellar. A cross-chain swap network does the swap; if it can't finish, the Bitcoin goes back to your address.</p>
        {plan && 'error' in plan && <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{plan.error}</p>}
        {error && <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{error}</p>}
        {!device.ok && <p className="text-xs text-dim">{device.reason} {device.fix}</p>}
        {order && planOk ? (
          <div className="space-y-2 rounded-2xl border border-line p-4 text-sm">
            <p className="font-medium">Swap {btcText(sats!)} BTC</p>
            <p>
              You get about <b>{order.expectedUsdc} USDC</b>, at least {order.minUsdc}, after Klyro's {(order.klyroFeeBps / 100).toFixed(2)}%{Number(order.klyroFlatUsdc) ? ` + ${order.klyroFlatUsdc} USDC` : ''}.
            </p>
            <p className="text-dim">Bitcoin network fee: {btcText(planOk.fee)} BTC. Usually takes {bridgeWait('btc')}.</p>
            <p className="text-xs text-dim">Once sent, this can't be cancelled. Your Klyro spending limits do not apply to Bitcoin.</p>
            <div className="flex gap-2">
              <Button variant="quiet" disabled={busy} onClick={() => setOrder(null)}>
                Cancel
              </Button>
              <Button variant="primary" className="flex-1" disabled={busy} onClick={confirm}>
                {busy && <Spin className="size-4" />}
                Confirm
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="primary" className="h-13 w-full text-base" disabled={busy || !device.ok || !planOk} onClick={review}>
            {busy ? <Busy>Getting a price…</Busy> : 'Review swap'}
          </Button>
        )}
      </div>
    </Panel>
  )
}
