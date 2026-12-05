import { useState } from 'react'
import { motion } from 'motion/react'
import { BadgeCheck, Clock, Home, IdCard, Loader2, Lock } from 'lucide-react'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, Field, PageHead, Panel, cx, rise, SkeletonPanel } from '../../components/ui'
import { toast, ErrorToast } from '../../components/Toast'
import { stellar, StellarError, type Kyc } from '../../lib/stellar'
import { useStore } from '../../lib/store'

const ngn = (n: number) => `₦${n.toLocaleString()}`
const usd = (n: number) => `$${n.toLocaleString()}`

export default function Verify() {
  return (
    <>
      <PageHead title="Account tiers">
        Like your bank: verify your NIN to start sending, add your BVN for higher limits, and confirm your address and ID for the highest. Klyro checks every transfer against your tier before it signs anything.
      </PageHead>
      <StellarGate>
        <Tiers />
      </StellarGate>
    </>
  )
}

function Tiers() {
  const k = usePrivate((a) => stellar.kyc(a))
  if (k.needsSignIn) return <Panel label="Verification"><SignInPrompt onSignIn={k.signIn} what="your verification" /></Panel>
  if (!k.data) return k.error ? <><ErrorToast message={k.error} title="Verification" /><p className="text-sm text-dim">Nothing to show right now.</p></> : <SkeletonPanel rows={3} />
  const d = k.data
  if (d.provider === 'none')
    return (
      <Panel label="Verification">
        <p className="text-sm text-dim">Identity checks are turned off on this server, so there are no tier limits: you can send without verifying your NIN or BVN.</p>
      </Panel>
    )
  return (
    <motion.div initial="hidden" animate="show" className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {d.tiers.map((t) => {
          const done = d.tier >= t.tier
          const current = d.tier === t.tier
          return (
            <motion.div key={t.tier} variants={rise} className={cx('card p-4', current && 'ring-2 ring-acid')}>
              <div className="flex items-center justify-between">
                <span className="font-display font-semibold">{t.name}</span>
                {done ? <BadgeCheck className="size-4 text-mint" /> : <Lock className="size-4 text-faint" />}
              </div>
              <p className="mt-1 text-xs text-dim">{t.requirement}</p>
              {t.tier === 0 ? (
                <p className="mt-3 text-sm">Receive only</p>
              ) : (
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex justify-between">
                    <dt className="text-dim">Per transfer</dt>
                    <dd className="font-mono">{ngn(t.perTxNgn)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-dim">Per day</dt>
                    <dd className="font-mono">{ngn(t.dailyNgn)}</dd>
                  </div>
                  <p className="text-right text-[11px] text-faint">
                    ≈ {usd(t.perTxUsd)} / {usd(t.dailyUsd)}
                  </p>
                </dl>
              )}
            </motion.div>
          )
        })}
      </div>
      {d.provider === 'mock' && <p className="text-xs text-warn">Test mode: identity numbers are not checked against NIMC or NIBSS. Numbers starting 000 fail.</p>}
      <div className="grid gap-5 lg:grid-cols-3">
        <IdStep kind="nin" kyc={d} onDone={k.reload} />
        <IdStep kind="bvn" kyc={d} onDone={k.reload} />
        <AddressStep kyc={d} onDone={k.reload} />
      </div>
    </motion.div>
  )
}

function IdStep({ kind, kyc, onDone }: { kind: 'nin' | 'bvn'; kyc: Kyc; onDone: () => void }) {
  const address = useStore((s) => s.stellar!.address)
  const done = kind === 'nin' ? kyc.nin : kyc.bvn
  const locked = kind === 'bvn' && kyc.tier < 1
  const [number, setNumber] = useState('')
  const [first, setFirst] = useState(kyc.name?.split(' ')[0] ?? '')
  const [last, setLast] = useState(kyc.name?.split(' ').slice(1).join(' ') ?? '')
  const [dob, setDob] = useState('')
  const [busy, setBusy] = useState(false)
  const title = kind === 'nin' ? 'Tier 1 · NIN' : 'Tier 2 · BVN'
  const why = kind === 'nin' ? 'Your 11-digit National Identification Number. Dial *346# to get it.' : 'Your 11-digit Bank Verification Number. Dial *565*0# to get it.'
  return (
    <Panel label={title} aside={<IdCard className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        {done ? (
          <p className="flex items-center gap-2 text-sm text-mint">
            <BadgeCheck className="size-4" /> Verified ({kind.toUpperCase()} ending {done.last4})
          </p>
        ) : locked ? (
          <p className="text-sm text-dim">Verify your NIN first.</p>
        ) : (
          <>
            <p className="text-xs text-dim">{why} Klyro stores only a fingerprint of it and the last 4 digits.</p>
            <Field label={kind.toUpperCase()} inputMode="numeric" maxLength={11} value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))} />
            <div className="grid grid-cols-2 gap-2">
              <Field label="First name" value={first} onChange={(e) => setFirst(e.target.value)} disabled={kind === 'bvn' && !!kyc.name} />
              <Field label="Last name" value={last} onChange={(e) => setLast(e.target.value)} disabled={kind === 'bvn' && !!kyc.name} />
            </div>
            <Field label="Date of birth" type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
            <Button
              variant="primary"
              className="w-full"
              disabled={busy || number.length !== 11 || !first.trim() || !last.trim() || !dob}
              onClick={async () => {
                setBusy(true)
                try {
                  await stellar.verifyId(address, kind, { number, firstName: first.trim(), lastName: last.trim(), dob })
                  toast.success(`${kind.toUpperCase()} verified`)
                  onDone()
                } catch (e) {
                  toast.error('Not verified', (e as StellarError).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy && <Loader2 className="size-4 animate-spin" />} Verify {kind.toUpperCase()}
            </Button>
          </>
        )}
      </div>
    </Panel>
  )
}

function AddressStep({ kyc, onDone }: { kyc: Kyc; onDone: () => void }) {
  const address = useStore((s) => s.stellar!.address)
  const [f, setF] = useState({ street: '', city: '', state: '', idType: 'drivers_licence', idNumber: '' })
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const st = kyc.tier3.status
  return (
    <Panel label="Tier 3 · Address and ID" aside={<Home className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        {st === 'approved' ? (
          <p className="flex items-center gap-2 text-sm text-mint">
            <BadgeCheck className="size-4" /> Approved
          </p>
        ) : st === 'pending' ? (
          <p className="flex items-center gap-2 text-sm text-warn">
            <Clock className="size-4" /> Under review. This usually takes one working day.
          </p>
        ) : kyc.tier < 2 ? (
          <p className="text-sm text-dim">Verify your BVN first.</p>
        ) : (
          <>
            {st === 'rejected' && <p className="text-sm text-bad">Your last request was declined{kyc.tier3.note ? `: ${kyc.tier3.note}` : ''}. Check the details and send again.</p>}
            <Field label="Street address" value={f.street} onChange={set('street')} />
            <div className="grid grid-cols-2 gap-2">
              <Field label="City" value={f.city} onChange={set('city')} />
              <Field label="State" value={f.state} onChange={set('state')} />
            </div>
            <label className="block">
              <span className="micro mb-1.5 block">Government ID</span>
              <select value={f.idType} onChange={set('idType')} className="h-11 w-full rounded-xl border border-line-strong bg-ink px-3 text-sm">
                <option value="drivers_licence">Driver's licence</option>
                <option value="international_passport">International passport</option>
                <option value="voters_card">Voter's card</option>
              </select>
            </label>
            <Field label="ID number" value={f.idNumber} onChange={set('idNumber')} />
            <Button
              variant="primary"
              className="w-full"
              disabled={busy || f.street.length < 3 || f.city.length < 2 || f.state.length < 2 || f.idNumber.length < 6}
              onClick={async () => {
                setBusy(true)
                try {
                  await stellar.verifyAddress(address, f)
                  toast.success('Sent for review')
                  onDone()
                } catch (e) {
                  toast.error('Not sent', (e as StellarError).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              Send for review
            </Button>
          </>
        )}
      </div>
    </Panel>
  )
}
