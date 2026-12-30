/** The Bitcoin wallet inside Receive: make it from the passkey, receive, and send. */
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bitcoin as BitcoinIcon, Info, ShieldCheck, Smartphone } from 'lucide-react'
import { BtcSend } from '../../components/BtcSend'
import { ProtectFirst } from '../../components/ProtectFirst'
import { QrCode } from '../../components/QrCode'
import { toast } from '../../components/Toast'
import { Button, CopyText, Panel, SkeletonPanel } from '../../components/ui'
import { btcDevice, createBtcAddress, PrfUnsupported } from '../../lib/btc'
import { btc, myAddress, type BtcWallet } from '../../lib/stellar'
import { useStore } from '../../lib/store'
import { explainPasskeyError } from '../../lib/passkey'
import { Spin } from '../../components/Spin'

const SATS = 100_000_000
/** Satoshis as BTC, to 8 places, trimmed. */
export const btcText = (sats: number) => (sats / SATS).toFixed(8).replace(/0+$/, '').replace(/\.$/, '.0')

/** Bitcoin as a network on Receive: make the wallet on a phone, receive to it, and buy BTC with naira into it. */
export function BitcoinCard() {
  const account = useStore((s) => s.account)!
  const wallet = myAddress() ?? ''
  const [w, setW] = useState<BtcWallet | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const device = btcDevice()

  const load = useCallback(() => {
    btc.get(wallet).then(setW, (e: Error) => setError(e.message))
  }, [wallet])
  useEffect(load, [load])
  // A deposit shows up on its own: look again every half minute while the page is open.
  useEffect(() => {
    if (!w?.address) return
    const t = setInterval(load, 30_000)
    return () => clearInterval(t)
  }, [w?.address, load])

  const create = async () => {
    setBusy(true)
    setError('')
    try {
      const address = await createBtcAddress(account.passkey)
      setW(await btc.register(wallet, address))
      toast.success('Bitcoin wallet ready', 'Your Bitcoin address is below.')
    } catch (e) {
      if (e instanceof PrfUnsupported) setError(e.message)
      else setError(explainPasskeyError(e).title)
    } finally {
      setBusy(false)
    }
  }

  if (!w && !error) return <SkeletonPanel />
  if (w && !w.enabled) return <Panel label="Bitcoin"><p className="p-5 text-sm text-dim">{w.reason ?? 'Bitcoin is not available yet.'}</p></Panel>

  if (!w?.address) {
    return (
      <Panel label="Make your Bitcoin wallet">
        <div className="space-y-4 p-5">
          <ul className="space-y-3 text-sm">
            <li className="flex gap-3"><Smartphone className="mt-0.5 size-5 shrink-0 text-dim" /><span>Made on your phone, with your fingerprint or face. You will be asked for your fingerprint or face twice, to check it gives the same wallet each time.</span></li>
            <li className="flex gap-3"><ShieldCheck className="mt-0.5 size-5 shrink-0 text-dim" /><span>Klyro stores only the address, never the key. The same fingerprint or face sign-in always gives the same wallet.</span></li>
            <li className="flex gap-3"><Info className="mt-0.5 size-5 shrink-0 text-dim" /><span>If you lose this fingerprint or face sign-in, only a recovery code can open the Bitcoin in it. After you make the wallet, make a code in Security, under Recovery.</span></li>
          </ul>
          {!device.ok ? (
            <div className="space-y-4">
              <p role="alert" className="rounded-xl bg-warn/10 px-4 py-3 text-sm"><span className="font-medium">{device.reason}</span> {device.fix}</p>
              {/* A link to this page, not a passkey code: the phone opens Klyro and makes the wallet there. */}
              <div className="flex flex-col items-center gap-3 sm:flex-row sm:gap-5">
                <QrCode url={`${location.origin}/app/bitcoin`} scanLine={false} />
                <p className="text-sm text-dim">Scan this with your phone camera. It opens this page in Klyro on your phone, where you can make the Bitcoin wallet.</p>
              </div>
            </div>
          ) : (
            <Button variant="primary" className="w-full" disabled={busy} onClick={create}>
              {busy ? <><Spin className="size-4" /> Waiting for your fingerprint or face…</> : <><BitcoinIcon className="size-4" /> Make my Bitcoin wallet</>}
            </Button>
          )}
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        </div>
      </Panel>
    )
  }

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <ProtectFirst network="Bitcoin" />
      {sending ? <BtcSend address={w.address} onDone={() => { setSending(false); load() }} /> : (
      <Panel label="Balance">
        <div className="space-y-1 p-5">
          <p className="font-display text-3xl font-semibold tabular-nums [overflow-wrap:anywhere]">{btcText(w.sats)} <span className="text-lg text-dim">BTC</span></p>
          {w.balanceKnown === false && <p className="text-sm text-dim">The balance could not be read just now. Try again in a moment.</p>}
          {w.pendingSats > 0 && <p className="text-sm text-dim">{btcText(w.pendingSats)} BTC on its way, waiting for confirmation.</p>}
          <div className="pt-3">
            <Link to="/app/buy" className="inline-flex h-11 items-center rounded-full bg-acid px-5 text-sm font-medium text-acid-fg">Buy Bitcoin with naira</Link>
            {w.sats > 0 && device.ok && <button type="button" onClick={() => setSending(true)} className="ml-2 inline-flex h-11 items-center rounded-full border border-line px-5 text-sm font-medium">Send</button>}
          </div>
          {w.sats > 0 && !device.ok && <p className="pt-3 text-sm text-dim">To send Bitcoin, open Klyro on your phone: the key is made there from your fingerprint or face.</p>}
        </div>
      </Panel>
      )}
      <Panel label="Receive Bitcoin">
        <div className="flex flex-col items-center gap-4 p-5">
          <QrCode url={`bitcoin:${w.address}`} scanLine={false} />
          <CopyText value={w.address} display={w.address} className="max-w-full text-center text-sm [overflow-wrap:anywhere]" />
          <p className="text-center text-sm text-dim">Only send Bitcoin on the Bitcoin network to this address. Anything else sent here is lost.</p>
        </div>
      </Panel>
    </div>
  )
}
