import { useEffect, useState } from 'react'
import { DoneButton } from '../../components/DoneButton'
import { Link, useSearchParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { AlertTriangle, Check, CheckCircle2, ChevronRight, Copy, Share2 } from 'lucide-react'
import { QrCode } from '../../components/QrCode'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, CopyText, PageHead, Panel, Segmented, SkeletonLines, SkeletonPanel, cx } from '../../components/ui'
import { HistoryRows, useHistory } from './StellarActivity'
import { toast } from '../../components/Toast'
import { useStarknetState } from '../../components/StarknetState'
import { useSuiHome } from '../../components/SuiSend'
import { cachedDeposit, depositInfo, depositUri, myAddress, short, stellar, type PayRequest } from '../../lib/stellar'
import { setState, useStore } from '../../lib/store'
import { fmtNgn, useNgnRate } from '../../lib/worth'
import { Spin } from '../../components/Spin'

/** Receive: the deposit address (G) and this wallet's memo, which every exchange and wallet can pay. */
export default function Receive() {
  return (
    <>
      <PageHead title="Receive">Get money in from an exchange or any wallet. To ask for a set amount, send a payment request instead.</PageHead>
      <StellarGate>
        <ReceiveCard />
        <DoneButton />
      </StellarGate>
    </>
  )
}

type Net = 'stellar' | 'starknet' | 'sui'

function ReceiveCard() {
  const [mode, setMode] = useState<'any' | 'set'>('any')
  // Where the sender sends from: an exchange must be told the network, or the coins are lost.
  const sn = useStarknetState().state
  const suiAddress = useSuiHome().home?.address
  const [params] = useSearchParams()
  const [net, setNet] = useState<Net>(() => (['stellar', 'starknet', 'sui'] as const).find((n) => n === params.get('net')) ?? 'stellar')
  const nets = [
    { value: 'stellar' as const, label: 'Stellar' },
    ...(sn ? [{ value: 'starknet' as const, label: 'Starknet' }] : []),
    ...(suiAddress ? [{ value: 'sui' as const, label: 'Sui' }] : []),
  ]
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap gap-2">
        <Segmented<'any' | 'set'> value={mode} onChange={setMode} options={[{ value: 'any', label: 'Any amount' }, { value: 'set', label: 'Set an amount' }]} />
        {nets.length > 1 && mode === 'any' && <Segmented<Net> value={net} onChange={setNet} options={nets} />}
      </div>
      {mode === 'any' && net === 'starknet' && sn ? (
        <StarknetReceive address={sn.address} />
      ) : mode === 'any' && net === 'sui' && suiAddress ? (
        <ChainReceive chain="Sui" address={suiAddress} assets={['SUI', 'USDC']} others="Ethereum, Base, Stellar" />
      ) : mode === 'set' ? (
        <AskAmount />
      ) : (
        <StellarDeposit />
      )}
    </div>
      <MoneyIn />
    </div>
  )
}

/** Type a price and show the code: the payer only confirms. */
export function AskAmount() {
  return (
    <Panel>
      <div className="flex flex-col items-center gap-4 px-5 py-8 text-center sm:px-8">
        <p className="max-w-sm text-sm text-dim">Type a price and show the code. The payer only confirms, and it turns green here when they pay.</p>
        <SetAmount />
      </div>
    </Panel>
  )
}

/** This wallet's Stellar deposit address and memo, which every exchange and wallet can pay. */
export function StellarDeposit() {
  const cached = cachedDeposit(myAddress())
  const d = usePrivate((a) => depositInfo(a))
  const info = d.data ?? cached
  if (!info && d.needsSignIn) return <Panel label="Receive"><SignInPrompt onSignIn={d.signIn} what="your deposit address" /></Panel>
  if (!info && d.error) return <Panel label="Receive"><p className="p-5 text-sm text-dim">{d.error}</p></Panel>
  if (!info) return <SkeletonPanel rows={5} />
  const both = `Stellar address: ${info.address}\nMemo: ${info.memo}`
  const share = () =>
    navigator.share
      ? navigator.share({ title: 'My Klyro deposit details', text: both }).catch(() => {})
      : navigator.clipboard.writeText(both).then(() => toast.success('Address and memo copied'), () => toast.error('Could not copy', 'Your browser blocked clipboard access.'))
  return (
    <Panel>
      <div className="grid md:grid-cols-[auto_minmax(0,1fr)]">
        {/* The code */}
        <div className="flex flex-col items-center justify-center gap-3 border-b border-line bg-raise/40 p-6 md:border-r md:border-b-0 md:p-8">
          <QrCode url={depositUri(info)} className="rounded-3xl ring-1 ring-line [&>div]:size-48 sm:[&>div]:size-52" />
          <p className="max-w-[15rem] text-center text-xs text-dim">Scan with any Stellar wallet. The address and memo fill in for you.</p>
          <div className="flex flex-wrap justify-center gap-1.5">
            {['XLM', 'USDC'].map((a) => (
              <span key={a} className="rounded-full bg-panel px-2.5 py-0.5 text-xs font-medium ring-1 ring-line">{a}</span>
            ))}
            <span className="rounded-full bg-panel px-2.5 py-0.5 text-xs text-dim ring-1 ring-line">Stellar network</span>
          </div>
        </div>

        {/* The details */}
        <div className="space-y-5 p-5 sm:p-7">
          <Detail step={1} label="Address" value={info.address}>
            <span className="block font-mono text-[13px] leading-relaxed break-all">{info.address}</span>
          </Detail>
          <Detail step={2} label="Memo" tag="Required" value={info.memo}>
            <span className="font-mono text-3xl font-semibold tracking-wide">{info.memo}</span>
          </Detail>
          <p className="flex gap-2 text-xs text-warn">
            <AlertTriangle className="mt-px size-3.5 shrink-0" />
            <span>Without the memo Klyro can't tell the money is yours, and the deposit has to be matched by hand.</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={share}>
              <Share2 className="size-4" /> Share address and memo
            </Button>
            <Link to="/app/requests" className="inline-flex h-10 items-center rounded-full border border-line px-4 text-sm font-medium hover:border-line-strong">
              Request a set amount
            </Link>
          </div>
          <div className="space-y-2 border-t border-line pt-4 text-xs text-dim">
            <p>Send only XLM or USDC on the Stellar network; coins sent on another network are lost. Deposits arrive in about a minute.</p>
            <details className="group">
              <summary className="cursor-pointer list-none font-medium text-fg">
                <ChevronRight className="mr-1 inline size-3.5 transition-transform group-open:rotate-90" />
                Wallet asks for one address with no memo?
              </summary>
              <p className="mt-2">Use this M address. It carries the memo inside it.</p>
              <CopyText value={info.muxed} display={`${info.muxed.slice(0, 14)}…${info.muxed.slice(-14)}`} className="mt-1 text-xs" />
            </details>
          </div>
        </div>
      </div>
    </Panel>
  )
}

/** The wallet's Starknet address: one plain address, no memo (it is the wallet's own account). */
export function StarknetReceive({ address }: { address: string }) {
  return <ChainReceive chain="Starknet" address={address} assets={['USDC', 'STRK', 'ETH']} others="Ethereum, Base, Stellar" />
}

/** A chain where the wallet has its own plain address (no memo): Starknet, Sui. */
export function ChainReceive({ chain, address, assets, others }: { chain: string; address: string; assets: string[]; others: string }) {
  const share = () =>
    navigator.share
      ? navigator.share({ title: `My Klyro address on ${chain}`, text: address }).catch(() => {})
      : navigator.clipboard.writeText(address).then(() => toast.success('Address copied'), () => toast.error('Could not copy', 'Your browser blocked clipboard access.'))
  return (
    <Panel>
      <div className="grid md:grid-cols-[auto_minmax(0,1fr)]">
        <div className="flex flex-col items-center justify-center gap-3 border-b border-line bg-raise/40 p-6 md:border-r md:border-b-0 md:p-8">
          <QrCode url={address} className="rounded-3xl ring-1 ring-line [&>div]:size-48 sm:[&>div]:size-52" />
          <div className="flex flex-wrap justify-center gap-1.5">
            {assets.map((a) => (
              <span key={a} className="rounded-full bg-panel px-2.5 py-0.5 text-xs font-medium ring-1 ring-line">{a}</span>
            ))}
            <span className="rounded-full bg-panel px-2.5 py-0.5 text-xs text-dim ring-1 ring-line">{chain} network</span>
          </div>
        </div>
        <div className="space-y-5 p-5 sm:p-7">
          <Detail step={1} label="Address" value={address}>
            <span className="block font-mono text-[13px] leading-relaxed break-all">{address}</span>
          </Detail>
          <Button variant="primary" onClick={share}>
            <Share2 className="size-4" /> Share address
          </Button>
          <div className="space-y-2 border-t border-line pt-4 text-xs text-dim">
            <p className="flex gap-2 text-warn">
              <AlertTriangle className="mt-px size-3.5 shrink-0" />
              <span>
                Send only {assets.slice(0, -1).join(', ')} or {assets[assets.length - 1]} on the {chain} network to this address. Coins sent on another network ({others}) are lost.
              </span>
            </p>
            <p>
              Withdrawing from an exchange? Choose <b className="font-medium text-fg">{chain}</b> as the network in its withdrawal form.
              {chain === 'Base' && ' Only native USDC is accepted here, not the older bridged USDbC.'}
            </p>
            <p>No memo needed: this address is yours alone. It shows in your balance with everything else.</p>
          </div>
        </div>
      </div>
    </Panel>
  )
}

/** What arrived lately, so a deposit can be seen landing without leaving the page. */
export function MoneyIn() {
  const history = useHistory()
  const rows = history.rows.filter((r) => r.dir === 'in')
  return (
    <Panel label="Money in" aside={<Link to="/app/history?filter=in" className="text-xs font-medium text-dim hover:text-fg">See all</Link>}>
      <div className="px-3 pb-3 sm:px-4">
        {history.tl.needsSignIn ? (
          <button onClick={history.tl.signIn} className="w-full py-6 text-sm text-dim underline underline-offset-2">
            Confirm it's you to see what arrived
          </button>
        ) : !history.tl.data ? (
          <SkeletonLines lines={4} className="py-4" />
        ) : rows.length === 0 ? (
          <p className="px-2 py-6 text-sm text-dim">Nothing received yet. Deposits show here about a minute after they're sent.</p>
        ) : (
          <HistoryRows rows={rows.slice(0, 6)} actions={false} />
        )}
      </div>
    </Panel>
  )
}

/** One numbered thing to copy: the whole row copies. */
function Detail({ step, label, tag, value, children }: { step: number; label: string; tag?: string; value: string; children: React.ReactNode }) {
  const [done, setDone] = useState(false)
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => (setDone(true), toast.success(`${label} copied`), setTimeout(() => setDone(false), 1400)),
      () => toast.error('Could not copy', 'Your browser blocked clipboard access.'),
    )
  return (
    <div>
      <p className="mb-1.5 flex items-center gap-2 text-xs font-medium text-dim">
        <span className="grid size-5 place-items-center rounded-full bg-fg text-xs font-semibold text-ink">{step}</span>
        {label}
        {tag && <span className="rounded-full bg-warn/12 px-2 py-px text-xs font-semibold text-warn">{tag}</span>}
      </p>
      <button type="button" onClick={copy} className="group flex w-full items-center gap-3 rounded-2xl border border-line bg-ink px-4 py-3 text-left transition-colors hover:border-line-strong">
        <span className="min-w-0 flex-1">{children}</span>
        <span className={cx('inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium', done ? 'bg-mint/12 text-mint' : 'bg-raise text-dim group-hover:text-fg')}>
          {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {done ? 'Copied' : 'Copy'}
        </span>
      </button>
    </div>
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
              <Spin className="size-3" /> Waiting for payment. The payer only confirms.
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
        <input data-amount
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
        {busy && <Spin className="size-4" />} Show code
      </Button>
    </form>
  )
}
