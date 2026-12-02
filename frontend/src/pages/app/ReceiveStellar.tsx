import { Link } from 'react-router-dom'
import { AlertTriangle, QrCode as QrIcon } from 'lucide-react'
import { QrCode } from '../../components/QrCode'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { CopyText, PageHead, Panel, SkeletonPanel } from '../../components/ui'
import { cachedDeposit, depositInfo, depositUri, myAddress } from '../../lib/stellar'

/** Receive: the deposit address (G) and this wallet's memo, which every exchange and wallet can pay. */
export default function Receive() {
  return (
    <>
      <PageHead title="Receive">Get XLM or USDC on Stellar from an exchange or any wallet. To ask for a set amount, send a payment request instead.</PageHead>
      <StellarGate>
        <ReceiveCard />
      </StellarGate>
    </>
  )
}

function ReceiveCard() {
  const cached = cachedDeposit(myAddress())
  const d = usePrivate((a) => depositInfo(a))
  const info = d.data ?? cached
  if (!info && d.needsSignIn) return <Panel label="Your deposit address"><SignInPrompt onSignIn={d.signIn} what="your deposit address" /></Panel>
  if (!info && d.error) return <Panel label="Your deposit address"><p className="p-5 text-sm text-dim">{d.error}</p></Panel>
  if (!info) return <div className="grid gap-5 lg:grid-cols-2"><SkeletonPanel rows={3} /><SkeletonPanel rows={4} /></div>
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <Panel label="Scan to pay" aside={<QrIcon className="size-3.5 text-dim" />}>
        <div className="flex flex-col items-center gap-3 p-6 text-center">
          <QrCode url={depositUri(info)} />
          <p className="text-xs text-dim">Wallets that scan Stellar payment codes fill in the address and memo for you.</p>
        </div>
      </Panel>
      <Panel label="Your deposit address">
        <div className="space-y-4 p-6">
          <div>
            <p className="micro">Address</p>
            <CopyText value={info.address} display={`${info.address.slice(0, 12)}…${info.address.slice(-12)}`} className="font-mono text-sm" />
          </div>
          <div>
            <p className="micro">Memo (required)</p>
            <CopyText value={info.memo} className="font-mono text-2xl font-semibold" />
          </div>
          <p className="flex gap-2 rounded-xl bg-warn/10 px-3 py-2 text-sm text-warn">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span>Always include the memo. It's how Klyro knows the money is yours. Without it, the deposit has to be matched by hand.</span>
          </p>
          <ul className="space-y-1 text-sm text-dim">
            <li>· Send only XLM or USDC on the Stellar network. Coins sent on another network are lost.</li>
            <li>· Deposits reach your wallet within about a minute.</li>
          </ul>
          <details className="text-sm">
            <summary className="cursor-pointer text-dim">Wallet asks for one address with no memo?</summary>
            <p className="mt-2 text-dim">Use this M address: it carries the memo inside it.</p>
            <CopyText value={info.muxed} display={`${info.muxed.slice(0, 12)}…${info.muxed.slice(-12)}`} className="font-mono text-xs" />
          </details>
          <Link to="/app/requests" className="inline-block text-sm font-medium text-fg underline decoration-acid decoration-2 underline-offset-4">
            Request a set amount instead
          </Link>
        </div>
      </Panel>
    </div>
  )
}
