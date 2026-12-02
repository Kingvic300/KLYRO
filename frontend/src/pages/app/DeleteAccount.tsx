/**
 * Delete my Klyro account: send everything the wallet holds to an address the owner picks, then
 * erase the account. Stellar is live; other networks are shown as coming soon.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import { AlertTriangle, ArrowUpRight, CheckCircle2, Trash2 } from 'lucide-react'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { reviewStellar } from '../../components/StellarReview'
import { Button, Field, PageHead, Panel, SkeletonLines, cx, rise } from '../../components/ui'
import { toast } from '../../components/Toast'
import { closeAccount, type StellarAction } from '../../lib/stellar'
import { resetDevice } from '../../lib/store'
import { fmtNgn, useWorth } from '../../lib/worth'

const CHAINS = [
  { id: 'stellar', label: 'Stellar', live: true },
  { id: 'solana', label: 'Solana', live: false },
  { id: 'ethereum', label: 'Ethereum and Base', live: false },
] as const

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
  const worth = useWorth(check.data?.left)
  const holds = Object.keys(check.data?.left ?? {}).length > 0

  if (check.needsSignIn) return <Panel><SignInPrompt onSignIn={check.signIn} what="what your account holds" /></Panel>
  if (!check.data) return <Panel><SkeletonLines lines={4} className="p-6" /></Panel>
  return (
    <motion.div initial="hidden" animate="show" className="grid gap-5 xl:grid-cols-2">
      <Step n={1} title="Move your money out" done={!holds}>
        {holds ? (
          <Sweep left={check.data.left} ngn={worth.ngn} onDone={check.reload} />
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

function Sweep({ left, ngn, onDone }: { left: Record<string, string>; ngn: number | null; onDone: () => void }) {
  const [chain, setChain] = useState<(typeof CHAINS)[number]['id']>('stellar')
  const [to, setTo] = useState('')
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  const target = to.trim()
  const valid = /^[GCM][A-Z2-7]{55}([A-Z2-7]{13})?$/.test(target)
  const isG = target.startsWith('G')

  const send = async () => {
    setBusy(true)
    try {
      const assets = Object.entries(left)
      // A memo (exchanges need one) only fits a single transfer, so each asset goes on its own.
      const actions: StellarAction[] =
        memo.trim() || assets.length === 1
          ? assets.map(([asset, amount]) => ({ type: 'transfer', asset, to: target, amount, ...(memo.trim() ? { memo: memo.trim() } : {}) }))
          : [{ type: 'batch', transfers: assets.map(([asset, amount]) => ({ asset, to: target, amount })) }]
      for (const a of actions) {
        const r = await reviewStellar(a, { feeMode: 'sponsored' })
        if (!r) return
      }
      toast.success('Sent', 'Everything in your wallet is on its way.')
      onDone()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-raise p-4">
        <p className="text-xs text-dim">Your wallet holds</p>
        <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{ngn === null ? '—' : fmtNgn(ngn)}</p>
        <p className="mt-1 font-mono text-sm text-dim">{Object.entries(left).map(([k, v]) => `${Number(v).toLocaleString(undefined, { maximumFractionDigits: 7 })} ${k}`).join(' · ')}</p>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">Send it to</p>
        <div className="flex flex-wrap gap-2" role="tablist">
          {CHAINS.map((c) => (
            <button key={c.id} role="tab" aria-selected={chain === c.id} disabled={!c.live} onClick={() => setChain(c.id)} className={cx('h-9 rounded-full border px-4 text-sm', chain === c.id ? 'border-fg bg-panel font-medium' : 'border-line text-dim', !c.live && 'cursor-not-allowed opacity-60')}>
              {c.label}
              {!c.live && <span className="ml-1.5 text-[11px]">soon</span>}
            </button>
          ))}
        </div>
      </div>
      <Field label="Stellar address" placeholder="G… (an exchange or another wallet) or C…" value={to} onChange={(e) => setTo(e.target.value)} />
      {isG && <Field label="Memo (if the exchange gave you one)" placeholder="Optional" value={memo} onChange={(e) => setMemo(e.target.value.replace(/\D/g, '').slice(0, 20))} inputMode="numeric" />}
      <p className="flex gap-2 text-xs text-dim">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
        Check the address carefully: Klyro can't get money back from a wrong address. A G address must already exist and accept USDC. Klyro pays the network fee.
      </p>
      <Button variant="primary" className="h-11 w-full" disabled={!valid || busy} onClick={send}>
        <ArrowUpRight className="size-4" /> {busy ? 'Sending…' : 'Send everything'}
      </Button>
    </div>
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
        <li>• Your wallet stays on the Stellar blockchain, empty. Nobody can use it without your passkey.</li>
        <li>• You can remove the Klyro passkey from your device's password settings afterwards.</li>
      </ul>
      {why.length > 0 && (
        <div className="space-y-1.5 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
          {why.map((w) => <p key={w}>{w}</p>)}
        </div>
      )}
      <Field label='Type DELETE to confirm' value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" disabled={!ready} />
      <Button variant="danger" className="h-11 w-full" disabled={!ready || typed.trim() !== 'DELETE' || busy} onClick={del}>
        <Trash2 className="size-4" /> {busy ? 'Deleting…' : 'Delete my Klyro account'}
      </Button>
    </div>
  )
}
