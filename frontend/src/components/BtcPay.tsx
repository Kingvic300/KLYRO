/** Paying a one-time Bitcoin address from the wallet's own coins, for a cash-out: the fee, then one approval on this device. */
import { useEffect, useMemo, useState } from 'react'
import { btcWalletKey } from '../lib/backupPasskey'
import { btcDevice } from '../lib/btc'
import { buildSend, planSend, SendError } from '../lib/btcSend'
import { explainPasskeyError } from '../lib/passkey'
import { btc, myAddress } from '../lib/stellar'
import { useStore } from '../lib/store'
import { Spin } from './Spin'
import { Button, Panel, SkeletonLines } from './ui'

const SATS = 100_000_000
const btcText = (sats: number) => (sats / SATS).toFixed(8).replace(/\.?0+$/, '')

export interface BtcCoin {
  address: string
  balance: string
}
/** The wallet's Bitcoin, when it holds any. */
export function useBtcCoin(): BtcCoin | null {
  const [coin, setCoin] = useState<BtcCoin | null>(null)
  useEffect(() => {
    const wallet = myAddress()
    if (!wallet) return
    btc.get(wallet).then((w) => setCoin(w.enabled && w.address && w.sats > 0 ? { address: w.address, balance: btcText(w.sats) } : null), () => {})
  }, [])
  return coin
}

export function BtcPay({ from, to, amount, forWhom, onSent, onCancel }: { from: string; to: string; amount: string; forWhom: string; onSent: () => void; onCancel: () => void }) {
  const wallet = myAddress()!
  const account = useStore((s) => s.account)!
  const [info, setInfo] = useState<Awaited<ReturnType<typeof btc.sendInfo>> | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const device = btcDevice()
  const sats = Math.round(Number(amount) * SATS)
  useEffect(() => {
    btc.sendInfo(wallet).then(setInfo, (e: Error) => setError(e.message))
  }, [wallet])
  const plan = useMemo(() => {
    if (!info) return null
    try {
      return planSend(info.utxos, sats, info.fees.normal, false)
    } catch (e) {
      return { error: e instanceof SendError ? e.message : 'This cannot be sent.' }
    }
  }, [info, sats])
  const ok = plan && !('error' in plan) ? plan : null
  const confirm = async () => {
    if (!info || !ok) return
    setBusy(true)
    setError('')
    let key: Uint8Array | null = null
    try {
      key = await btcWalletKey(account.passkey, from)
      const b = buildSend({ key, from, to, sats, feeRate: info.fees.normal, utxos: info.utxos, sweep: false })
      await btc.broadcast(wallet, b.hex)
      onSent()
    } catch (e) {
      const cancelled = e instanceof Error && ['NotAllowedError', 'AbortError'].includes(e.name)
      setError(cancelled ? explainPasskeyError(e).title : e instanceof Error ? e.message : 'Could not send.')
    } finally {
      key?.fill(0)
      setBusy(false)
    }
  }
  const problem = error || (plan && 'error' in plan ? plan.error : '') || (!device.ok ? `${device.reason} ${device.fix}` : '')
  return (
    <Panel label="Send from Bitcoin">
      <div className="space-y-3 p-5 text-sm">
        <p className="font-medium">Send {amount} BTC</p>
        <p>{forWhom}</p>
        {ok ? <p className="text-dim">Network fee: {btcText(ok.fee)} BTC, on top of the amount.</p> : !problem && <SkeletonLines lines={2} />}
        {problem && <p role="alert" className="text-bad">{problem}</p>}
        <p className="text-xs text-warn">Once sent, this can't be cancelled. Your Klyro spending limits do not apply to Bitcoin.</p>
        <div className="flex gap-2">
          <Button variant="quiet" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button variant="primary" className="flex-1" disabled={busy || !ok || !device.ok} onClick={confirm}>
            {busy && <Spin className="size-4" />} Confirm
          </Button>
        </div>
      </div>
    </Panel>
  )
}
