/** Reviews and sends one payment from the wallet's own Base, Monad or Ethereum account, on that network. Used by Send. */
import { Approx } from './Money'
import { useEffect, useState } from 'react'
import { evmWallet, sendEvm, type EvmAsset, type EvmNetwork, type EvmPrepared } from '../lib/stellar'
import { useStore } from '../lib/store'
import { refreshChainBalances } from './ChainBalances'
import { GasTopUp } from './GasTopUp'
import { Spin } from './Spin'
import { toast } from './Toast'
import { Button, Panel, SkeletonLines } from './ui'

/** `forWhom`: who the money ends up with, when `to` is only a bridge's deposit address. */
export function EvmPay({ network, to, asset, amount, forWhom, onSent, onCancel }: { network: EvmNetwork; to: string; asset: EvmAsset; amount: string; forWhom?: string; onSent: (r: { hash: string; explorer: string; pending?: boolean }) => void; onCancel: () => void }) {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const wallet = useStore((s) => s.stellar?.address)
  const [review, setReview] = useState<EvmPrepared | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Raised when a top-up lands: the payment is then prepared again.
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!rec || !wallet) return
    if (rec.kind === 'browser') return setError(`Sending from ${network.name} needs fingerprint or face sign-in. This device uses a browser key.`)
    let live = true
    evmWallet.prepare({ wallet, publicKey: rec.publicKey, network: network.id, to, asset, amount }).then((p) => live && setReview(p), (e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [rec, wallet, network, to, asset, amount, again])
  const confirm = async () => {
    if (!review) return
    setBusy(true)
    try {
      const r = await sendEvm(review, { network, to, asset, amount })
      refreshChainBalances()
      onSent(r)
    } catch (e) {
      // The prepared payment is used up either way: a new one has to be reviewed.
      toast.error('Not sent', (e as Error).message)
      onCancel()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label={`Send from ${network.name}`}>
      <div className="space-y-3 p-5 text-sm">
        {error ? (
          <p role="alert" className="text-bad">{error}</p>
        ) : !review ? (
          <SkeletonLines lines={3} />
        ) : (
          <>
            <p className="font-medium">{review.preview.title} <Approx amount={amount} symbol={asset === 'native' ? network.native : asset} /></p>
            {forWhom ? <p>{forWhom}</p> : <p className="font-mono text-xs break-all">{to}</p>}
            <p className="text-dim">
              Network fee: {review.preview.gas && 'up to '}{review.preview.fee.amount} {review.preview.fee.asset} <Approx amount={review.preview.fee.usd} symbol="USD" className="text-sm" />, on top of the amount.
              {review.preview.gas && ` ${network.name} takes it from your ${network.native} there. What it doesn't use is kept for your next fee.`}
            </p>
            {review.preview.risks.map((r) => (
              <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
                {r.title}: {r.explain}
              </p>
            ))}
            {review.preview.gas?.short && review.preview.risks.some((r) => r.code === 'gas') && <GasTopUp network={network} gas={review.preview.gas} onArrived={() => (setReview(null), setAgain((n) => n + 1))} />}
            <p className="text-xs text-warn">Once sent, this can't be cancelled. Your Klyro spending limits and lock do not apply on {network.name}.</p>
          </>
        )}
        <div className="flex gap-2">
          <Button variant="quiet" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          {!error && (
            <Button variant="primary" className="flex-1" disabled={busy || !review || review.blocked} onClick={confirm}>
              {busy && <Spin className="size-4" />}
              {review?.blocked ? 'Blocked' : 'Confirm'}
            </Button>
          )}
        </div>
      </div>
    </Panel>
  )
}
