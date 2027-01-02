/**
 * Delete my Klyro account: send everything the wallet holds out, each asset to the address the
 * owner enters for it, then erase the account.
 */
import { Busy } from '../../components/Spin'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import { AlertTriangle, ArrowUpRight, CheckCircle2, Trash2 } from 'lucide-react'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { reviewStellar } from '../../components/StellarReview'
import { Button, Field, PageHead, Panel, SkeletonLines, cx, rise } from '../../components/ui'
import { toast } from '../../components/Toast'
import { closeAccount, isStarknetAddress, type Holding } from '../../lib/stellar'
import { resetDevice } from '../../lib/store'
import { fmtNgn, useWorth } from '../../lib/worth'

export default function DeleteAccount() {
  return (
    <>
      <PageHead title="Delete account">Move your money out, then remove your Klyro account. This can't be undone.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const check = usePrivate((a) => closeAccount.check(a))
  // Older servers only list Stellar balances (`left`); newer ones list every holding with its network.
  const holdings: Holding[] = check.data?.holdings ?? Object.entries(check.data?.left ?? {}).map(([asset, amount]) => ({ network: 'stellar' as const, asset, amount, from: '' }))
  const worth = useWorth(Object.fromEntries(holdings.map((h) => [h.asset, Number(h.amount) + Number(holdings.find((x) => x !== h && x.asset === h.asset)?.amount ?? 0)])))
  const holds = holdings.length > 0

  if (check.needsSignIn) return <Panel><SignInPrompt onSignIn={check.signIn} what="what your account holds" /></Panel>
  if (!check.data) return <Panel><SkeletonLines lines={4} className="p-6" /></Panel>
  return (
    <motion.div initial="hidden" animate="show" className="grid gap-5 xl:grid-cols-2">
      <Step n={1} title="Move your money out" done={!holds}>
        {holds ? (
          <Sweep holdings={holdings} ngn={worth.ngn} onDone={check.reload} />
        ) : (
          <p className="flex items-center gap-2 text-sm text-dim"><CheckCircle2 className="size-4 text-mint" /> Your wallet is empty. Nothing to move.</p>
        )}
      </Step>
      <Step n={2} title="Delete your account" done={false}>
        <Remove ready={check.data.ok} why={check.data.why.filter((w) => !holds || !/still holds/.test(w))} />
      </Step>
    </motion.div>
  )
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <motion.div variants={rise}>
      <Panel>
        <div className="space-y-4 p-6">
          <div className="flex items-center gap-3">
            <span className={cx('grid size-8 place-items-center rounded-full font-display text-sm font-bold', done ? 'bg-mint/15 text-mint' : 'bg-raise')}>{done ? <CheckCircle2 className="size-4" /> : n}</span>
            <h2 className="font-display text-xl font-semibold">{title}</h2>
          </div>
          {children}
        </div>
      </Panel>
    </motion.div>
  )
}

/**
 * Each asset goes to its own address: an exchange usually has a different deposit address (and
 * network) for each coin. A row is sent on its own, with its own review.
 */
function Sweep({ holdings, ngn, onDone }: { holdings: Holding[]; ngn: number | null; onDone: () => void }) {
  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-raise p-4">
        <p className="text-xs text-dim">Your wallet holds</p>
        <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{ngn === null ? '—' : fmtNgn(ngn)}</p>
      </div>
      <p className="text-sm text-dim">Enter where each one should go. Use the deposit address your exchange or other wallet shows for that coin and network.</p>
      <ul className="space-y-3">
        {holdings.map((h) => (
          <SweepRow key={`${h.network}-${h.asset}`} h={h} onDone={onDone} />
        ))}
      </ul>
      <p className="flex gap-2 text-xs text-dim">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
        Check each address carefully: Klyro can't get money back from a wrong address. 
      </p>
    </div>
  )
}

function SweepRow({ h, onDone }: { h: Holding; onDone: () => void }) {
  const [to, setTo] = useState('')
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  const target = to.trim()
  const starknetHere = h.network === 'starknet'
  const valid = starknetHere ? isStarknetAddress(target) : /^[GCM][A-Z2-7]{55}([A-Z2-7]{13})?$/.test(target)
  const where = starknetHere ? 'Starknet' : 'Stellar'
  const send = async () => {
    setBusy(true)
    try {
      const r = await reviewStellar({ type: 'transfer', asset: h.asset, to: target, amount: h.amount, ...(memo.trim() ? { memo: memo.trim() } : {}) }, { feeMode: 'sponsored', network: h.network })
      if (r) {
        toast.success(`${h.asset} sent`, 'It is on its way.')
        onDone()
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="space-y-3 rounded-2xl border border-line p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-display text-lg font-semibold tabular-nums">
          {Number(h.amount).toLocaleString(undefined, { maximumFractionDigits: 7 })} {h.asset}
        </span>
        <span className="text-xs text-dim">send on {where}</span>
      </div>
      <Field
        label={`${h.asset} address`}
        placeholder={starknetHere ? '0x… (a Starknet address)' : 'G… (an exchange or another wallet) or C…'}
        value={to}
        onChange={(e) => setTo(e.target.value)}
        hint={target && !valid ? `Not a ${where} address. ${h.asset} here can only go to a ${where} address.` : undefined}
      />
      {!starknetHere && target.startsWith('G') && <Field label="Memo (if the exchange gave you one)" placeholder="Optional" value={memo} onChange={(e) => setMemo(e.target.value.replace(/\D/g, '').slice(0, 20))} inputMode="numeric" />}
      <Button variant="primary" className="h-10 w-full" disabled={!valid || busy} onClick={send}>
        <ArrowUpRight className="size-4" /> {busy ? <Busy>Sending…</Busy> : `Send all ${h.asset}`}
      </Button>
    </li>
  )
}

function Remove({ ready, why }: { ready: boolean; why: string[] }) {
  const nav = useNavigate()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const del = async () => {
    setBusy(true)
    try {
      const { myAddress } = await import('../../lib/stellar')
      await closeAccount.remove(myAddress()!)
      sessionStorage.clear()
      resetDevice()
      toast.success('Account deleted', 'Your Klyro account is gone. Thank you for using Klyro.')
      nav('/', { replace: true })
    } catch (e) {
      toast.error('Not deleted', (e as Error).message)
      setBusy(false)
    }
  }
  return (
    <div className="space-y-4">
      <ul className="space-y-1.5 text-sm text-dim">
        <li>• Your activity, devices, recurring payments, identity checks (your NIN and BVN can be used again) and deposit memo are erased.</li>
        <li>• Records of finished naira, bill and bridge payments are kept, as the law requires.</li>
        <li>• If you used naira, a sealed record of your name and contact details is kept for five years, as the law requires. Then it is erased.</li>
        <li>• Your wallet stays on the blockchain, empty. Nobody can use it without your fingerprint or face.</li>
        <li>• You can remove Klyro from your device's saved sign-ins afterwards.</li>
      </ul>
      {why.length > 0 && (
        <div className="space-y-1.5 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
          {why.map((w) => <p key={w}>{w}</p>)}
        </div>
      )}
      <Field label='Type DELETE to confirm' value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" disabled={!ready} />
      <Button variant="danger" className="h-11 w-full" disabled={!ready || typed.trim() !== 'DELETE' || busy} onClick={del}>
        <Trash2 className="size-4" /> {busy ? <Busy>Deleting…</Busy> : 'Delete my Klyro account'}
      </Button>
    </div>
  )
}
