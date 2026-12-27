import { FromChips, TheyReceive } from './SendCard'
import { AmountPad, Money, useMoney } from './Money'
import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Check } from 'lucide-react'
import { Button, Field, Panel, SkeletonLines } from './ui'
import { toast } from './Toast'
import { btcWalletKey } from '../lib/backupPasskey'
import { buildSend, parseBtcAddress, planSend, SendError, type BuiltSend } from '../lib/btcSend'
import { btc, myAddress } from '../lib/stellar'
import { explainPasskeyError } from '../lib/passkey'
import { useStore } from '../lib/store'
import { Spin } from './Spin'

const SATS = 100_000_000
const btcText = (sats: number) => (sats / SATS).toFixed(8).replace(/0+$/, '').replace(/\.$/, '.0')
type Info = Awaited<ReturnType<typeof btc.sendInfo>>
type Speed = 'slow' | 'normal' | 'fast'
const SPEEDS: { id: Speed; label: string; when: string }[] = [
  { id: 'slow', label: 'Slow', when: 'about an hour' },
  { id: 'normal', label: 'Normal', when: 'about 30 minutes' },
  { id: 'fast', label: 'Fast', when: 'next block, about 10 minutes' },
]
/** BTC text to whole satoshis, or null when it is not a clean amount with at most 8 decimals. */
const toSats = (t: string) => (/^\d*\.?\d{0,8}$/.test(t.trim()) && Number(t) > 0 ? Math.round(Number(t) * SATS) : null)

/** Send Bitcoin: choose, review, confirm with the passkey. Cancel is available until the passkey prompt. */
export function BtcSend({ address: from, onDone }: { address: string; onDone: () => void }) {
  const account = useStore((s) => s.account)!
  const wallet = myAddress() ?? ''
  const [info, setInfo] = useState<Info | null>(null)
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const money = useMoney('BTC')
  const [sweep, setSweep] = useState(false)
  const [speed, setSpeed] = useState<Speed>('normal')
  const [step, setStep] = useState<'form' | 'review' | 'sending' | 'sent'>('form')
  const [built, setBuilt] = useState<BuiltSend | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    btc.sendInfo(wallet).then(setInfo, (e: Error) => setError(e.message))
  }, [wallet])

  const rate = info?.fees[speed] ?? 0
  const sats = sweep ? 0 : toSats(amount)
  const preview = useMemo(() => {
    if (!info || !rate) return null
    try {
      if (!sweep && !sats) return null
      return planSend(info.utxos, sats ?? 0, rate, sweep, info.klyroFee)
    } catch (e) {
      return e instanceof SendError ? { error: e.message } : null
    }
  }, [info, rate, sats, sweep])
  const planOk = preview && !('error' in preview) ? preview : null
  const dest = parseBtcAddress(to)
  const confirmed = info?.utxos.filter((u) => u.confirmed).reduce((n, u) => n + u.value, 0) ?? 0
  const waiting = info ? info.utxos.filter((u) => !u.confirmed).reduce((n, u) => n + u.value, 0) : 0

  const review = () => {
    setError('')
    if (!dest) return setError('That is not a valid Bitcoin address.')
    if (dest === from) return setError('That is your own address.')
    if (!planOk) return setError(preview && 'error' in preview ? preview.error : 'Enter an amount.')
    setStep('review')
  }

  const send = async () => {
    if (!info || !dest) return
    setStep('sending')
    setError('')
    let key: Uint8Array | null = null
    try {
      key = await btcWalletKey(account.passkey, from)
      const b = buildSend({ key, from, to: dest, sats: sats ?? 0, feeRate: rate, utxos: info.utxos, sweep, klyro: info.klyroFee })
      setBuilt(b)
      await btc.broadcast(wallet, b.hex)
      setStep('sent')
      toast.success('Bitcoin sent', 'It shows as pending until the network confirms it.')
    } catch (e) {
      setStep('review')
      const cancelled = e instanceof Error && ['NotAllowedError', 'AbortError'].includes(e.name)
      setError(cancelled ? explainPasskeyError(e).title : e instanceof Error ? e.message : 'Could not send.')
    } finally {
      key?.fill(0)
    }
  }

  if (!info) return <Panel label="Send Bitcoin">{error ? <p className="p-5 text-sm text-dim">{error}</p> : <SkeletonLines lines={4} className="p-5" />}</Panel>

  if (step === 'sent' && built) {
    return (
      <Panel label="Sent">
        <div className="space-y-3 p-5">
          <p className="flex items-center gap-2 font-medium"><Check className="size-5 text-mint" /> {money(btcText(built.sats), 'BTC')} is on its way</p>
          <p className="text-sm text-dim">{built.klyro ? 'Fees' : 'Fee'} {btcText(built.fee + built.klyro)} BTC. It is confirmed after the network includes it in a block.</p>
          <a className="block break-all text-sm underline" href={`https://mempool.space/tx/${built.txid}`} target="_blank" rel="noreferrer">View transaction {built.txid.slice(0, 12)}…</a>
          <Button className="w-full" onClick={onDone}>Done</Button>
        </div>
      </Panel>
    )
  }

  if (step === 'review' || step === 'sending') {
    const p = planOk!
    return (
      <Panel label="Review">
        <div className="space-y-4 p-5">
          <dl className="space-y-3 text-sm">
            <div><dt className="micro">To</dt><dd className="font-mono break-all">{dest}</dd></div>
            <div className="flex justify-between"><dt className="text-dim">They receive</dt><dd className="text-right font-medium tabular-nums"><Money amount={btcText(p.send)} symbol="BTC" /></dd></div>
            <div className="flex justify-between"><dt className="text-dim">Network fee</dt><dd className="text-right tabular-nums"><Money amount={btcText(p.fee)} symbol="BTC" /></dd></div>
            {p.klyro > 0 && <div className="flex justify-between"><dt className="text-dim">Klyro fee</dt><dd className="text-right tabular-nums"><Money amount={btcText(p.klyro)} symbol="BTC" /></dd></div>}
            <div className="flex justify-between border-t border-line pt-3"><dt>Total from your wallet</dt><dd className="text-right font-medium tabular-nums"><Money amount={btcText(p.send + p.fee + p.klyro)} symbol="BTC" /></dd></div>
          </dl>
          <p className="text-sm text-dim">Bitcoin sends cannot be undone. Check the address, character by character.</p>
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          <Button variant="primary" className="w-full" disabled={step === 'sending'} onClick={send}>
            {step === 'sending' ? <><Spin className="size-4" /> Waiting for your fingerprint or face…</> : 'Confirm'}
          </Button>
          <Button className="w-full" disabled={step === 'sending'} onClick={() => { setStep('form'); setError('') }}>Cancel</Button>
        </div>
      </Panel>
    )
  }

  return (
    <Panel label="Send Bitcoin">
      <div className="space-y-4 p-5">
        <FromChips value="btc" coins={[{ key: 'btc', symbol: 'BTC', network: 'Bitcoin', balance: btcText(confirmed) || 0 }]} />
        <div>
          {sweep ? <Money amount={btcText(planOk?.send ?? 0)} symbol="BTC" className="font-display text-4xl font-semibold" /> : <AmountPad asset="BTC" value={amount} onChange={setAmount} have={btcText(confirmed)} most="0" />}
          <button type="button" className="mt-1.5 text-sm text-dim underline underline-offset-4 hover:text-fg" onClick={() => setSweep((v) => !v)}>
            {sweep ? 'Type an amount instead' : `Send everything, ${money(btcText(confirmed), 'BTC')}`}
          </button>
        </div>
        <TheyReceive value="BTC" options={['BTC']} />
        <Field label="To address" placeholder="bc1…" value={to} onChange={(e) => setTo(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        <div>
          <span className="micro mb-1.5 block">Speed</span>
          <div className="grid grid-cols-3 gap-2">
            {SPEEDS.map((s) => (
              <button key={s.id} type="button" onClick={() => setSpeed(s.id)} className={`rounded-xl border px-2 py-2.5 text-left text-sm ${speed === s.id ? 'border-acid-ink bg-raise' : 'border-line'}`}>
                <span className="block font-medium">{s.label}</span>
                <span className="block text-xs text-dim">{s.when}</span>
              </button>
            ))}
          </div>
        </div>
        {planOk && <p className="text-sm text-dim">Network fee about {money(btcText(planOk.fee), 'BTC')} ({info.fees[speed]} sat/vB).{planOk.klyro > 0 && ` Klyro fee ${money(btcText(planOk.klyro), 'BTC')}.`}</p>}
        {waiting > 0 && <p className="text-sm text-dim">{btcText(waiting)} BTC is still waiting for confirmation and can't be sent yet.</p>}
        {(error || (preview && 'error' in preview && (amount || sweep))) && <p role="alert" className="text-sm text-bad">{error || (preview as { error: string }).error}</p>}
        <Button variant="primary" className="w-full" onClick={review} disabled={!to || (!sweep && !amount)}>
          <ArrowUpRight className="size-4" /> Review
        </Button>
        <Button className="w-full" onClick={onDone}>Cancel</Button>
      </div>
    </Panel>
  )
}
