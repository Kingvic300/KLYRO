import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import { AlertTriangle, CheckCircle2, Loader2, QrCode as QrIcon } from 'lucide-react'
import { QrCode } from '../../components/QrCode'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, CopyText, PageHead, Panel, SkeletonPanel, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { cachedDeposit, depositInfo, depositUri, myAddress, short, stellar, type PayRequest } from '../../lib/stellar'
import { setState, useStore } from '../../lib/store'
import { fmtNgn, useNgnRate } from '../../lib/worth'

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
      <ScanToPay any={depositUri(info)} />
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
          <Link to="/app/requests" className="inline-block text-sm font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg">
            Request a set amount instead
          </Link>
        </div>
      </Panel>
    </div>
  )
}

/** The QR to show a payer: any amount (the deposit address), or a set amount they only confirm. */
function ScanToPay({ any }: { any: string }) {
  const [fixed, setFixed] = useState(false)
  return (
    <Panel label="Scan to pay" aside={<QrIcon className="size-3.5 text-dim" />}>
      <div className="flex flex-col items-center gap-4 p-6 text-center">
        <div className="flex w-full max-w-xs gap-1 rounded-full bg-raise p-1">
          {[false, true].map((f) => (
            <button key={String(f)} onClick={() => setFixed(f)} className={cx('flex-1 rounded-full px-3 py-1.5 text-sm', fixed === f ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
              {f ? 'Set an amount' : 'Any amount'}
            </button>
          ))}
        </div>
        {fixed ? (
          <SetAmount />
        ) : (
          <>
            <QrCode url={any} />
            <p className="text-xs text-dim">Wallets that scan Stellar payment codes fill in the address and memo for you.</p>
          </>
        )}
      </div>
    </Panel>
  )
}

/** For sellers: type the price, show the code, see it turn green when paid. */
function SetAmount() {
  const unit = useStore((s) => s.payUnit)
  const rate = useNgnRate()
  const [ngnMode, setNgnMode] = useState(unit === 'NGN')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [req, setReq] = useState<PayRequest | null>(null)
  const usdc = ngnMode ? (rate && Number(value) > 0 ? (Math.ceil((Number(value) / rate) * 100) / 100).toFixed(2) : '') : value

  // Watch for the payment.
  useEffect(() => {
    if (!req || req.status !== 'open') return
    const t = setInterval(
      () =>
        stellar.request(req.id).then((r) => {
          setReq(r)
          if (r.status === 'paid') toast.success(`Paid: ${r.amount} USDC`, r.paidBy ? `From ${short(r.paidBy)}` : undefined)
        }, () => {}),
      4000,
    )
    return () => clearInterval(t)
  }, [req])

  async function make() {
    const to = myAddress()
    if (!to || !(Number(usdc) > 0)) return
    setBusy(true)
    try {
      const label = ngnMode ? `${fmtNgn(Number(value)).replace(/\.00$/, '')}` : undefined
      const r = await stellar.createRequest({ to, asset: 'USDC', amount: usdc, memo: label })
      setReq(await stellar.request(r.id))
    } catch (e) {
      toast.error('Could not make the code', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (req)
    return (
      <div className="flex w-full flex-col items-center gap-3">
        {req.status === 'paid' ? (
          <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="flex size-56 flex-col items-center justify-center gap-2 rounded-3xl bg-mint/15">
            <CheckCircle2 className="size-16 text-mint" />
            <p className="font-display text-xl font-semibold text-mint">Paid</p>
          </motion.div>
        ) : (
          <QrCode url={`${location.origin}/pay/${req.id}`} />
        )}
        <p className="font-display text-3xl font-semibold">{req.memo ?? `${req.amount} USDC`}</p>
        {req.memo && <p className="text-sm text-dim">{req.amount} USDC</p>}
        <p className="flex items-center gap-1.5 text-xs text-dim">
          {req.status === 'open' ? (
            <>
              <Loader2 className="size-3 animate-spin" /> Waiting for payment. The payer only confirms.
            </>
          ) : (
            `This code is ${req.status}.`
          )}
        </p>
        <Button variant={req.status === 'paid' ? 'primary' : 'quiet'} onClick={() => (setReq(null), setValue(''))}>
          New amount
        </Button>
      </div>
    )

  return (
    <form
      className="w-full max-w-xs space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        make()
      }}
    >
      <div className="flex items-end justify-center gap-2">
        {ngnMode && <span className="mb-1 font-display text-4xl font-semibold text-dim">₦</span>}
        <input
          autoFocus
          inputMode="decimal"
          aria-label={ngnMode ? 'Amount in naira' : 'Amount in USDC'}
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ''))}
          placeholder="0"
          className="w-full min-w-0 bg-transparent text-center font-display text-5xl font-semibold tracking-tight placeholder:text-faint focus:outline-none"
        />
      </div>
      <p className="text-xs text-dim">
        {ngnMode ? (rate === null ? 'Loading the naira rate…' : usdc ? `They pay ${usdc} USDC` : 'Paid in USDC at today\'s rate') : rate && Number(value) > 0 ? `≈ ${fmtNgn(Number(value) * rate)}` : 'Paid in USDC'}
        <button
          type="button"
          onClick={() => {
            setNgnMode(!ngnMode)
            setValue('')
            setState((s) => ({ ...s, payUnit: ngnMode ? 'asset' : 'NGN' }))
          }}
          className="ml-2 text-acid-ink"
        >
          Use {ngnMode ? 'USDC' : 'naira'}
        </button>
      </p>
      <Button type="submit" variant="primary" className="h-12 w-full text-base" disabled={busy || !(Number(usdc) > 0)}>
        {busy && <Loader2 className="size-4 animate-spin" />} Show code
      </Button>
    </form>
  )
}
