import { Busy } from './Spin'
import { useState } from 'react'
import { Button, Panel } from './ui'
import { toast } from './Toast'
import { btcDevice, createBtcAddress, PrfUnsupported } from '../lib/btc'
import { explainPasskeyError } from '../lib/passkey'
import { btc, myAddress } from '../lib/stellar'
import { useStore } from '../lib/store'

/** Swapping into BTC before a Bitcoin wallet exists: make it here (one passkey prompt), then carry on to it. */
export function MakeBitcoin({ onDone, onBack }: { onDone: (address: string) => void; onBack: () => void }) {
  const account = useStore((s) => s.account)!
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const device = btcDevice()
  const make = async () => {
    setBusy(true)
    setError('')
    try {
      const me = myAddress()
      if (!me) throw new Error('Your wallet is still being set up.')
      const address = await createBtcAddress(account.passkey)
      const w = await btc.register(me, address)
      toast.success('Bitcoin wallet ready', 'Continuing your swap to it.')
      onDone(w.address ?? address)
    } catch (e) {
      setError(e instanceof PrfUnsupported || (e as Error).message === 'Your wallet is still being set up.' ? (e as Error).message : explainPasskeyError(e).title)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label="Bitcoin">
      <div className="space-y-4 p-5">
        <p className="font-display text-lg font-semibold">Make your Bitcoin wallet first</p>
        <p className="text-sm text-dim">You need a Bitcoin address to receive BTC. Your phone makes it from your fingerprint or face, so Klyro never holds the key. It takes one fingerprint or face check, then your swap carries on.</p>
        {!device.ok && <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{device.reason} {device.fix}</p>}
        {error && <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{error}</p>}
        <div className="flex gap-3">
          <Button variant="primary" disabled={busy || !device.ok} onClick={make} className="h-12 flex-1">
            {busy ? <Busy>Working…</Busy> : 'Make my Bitcoin wallet'}
          </Button>
          <Button onClick={onBack} className="h-12">Back</Button>
        </div>
      </div>
    </Panel>
  )
}
