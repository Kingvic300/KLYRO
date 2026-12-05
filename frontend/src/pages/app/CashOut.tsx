import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { BadgeCheck, Banknote } from 'lucide-react'
import { reviewStellarLater } from '../../components/StellarReview'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { Button, Dot, Field, PageHead, Panel, Skeleton, SkeletonPanel } from '../../components/ui'
import { toast, ErrorToast } from '../../components/Toast'
import { cashout, type CashoutOrder } from '../../lib/stellar'

const LABEL: Record<CashoutOrder['status'], string> = {
  awaiting_deposit: 'Waiting for your transfer',
  deposited: 'Sent, waiting for the bank',
  processing: 'Paying your bank',
  success: 'Paid to your bank',
  refund_due: 'Payout failed, refund on its way',
  refunding: 'Refunding to your account',
  refunded: 'Refunded',
  failed: 'Failed',
  expired: 'Expired',
}
const DONE = new Set<CashoutOrder['status']>(['success', 'refunded', 'failed', 'expired'])
const naira = (n: number | string) => `₦${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`

export default function CashOut() {
  return (
    <>
      <PageHead title="Cash out">Send USDC from your Klyro account to any Nigerian bank account. You confirm one transfer with your passkey; the naira lands in the account.</PageHead>
      <StellarGate>
        <CashOutFlow />
      </StellarGate>
    </>
  )
}

/**
 * `embedded`: inside the Klyro Connect popup, opened by an app's cashOut(). `usdc` pre-fills the
 * naira for about that much USDC (Klyro's fee included); `onStarted` hands the order back to the app.
 */
export function CashOutFlow({ embedded }: { embedded?: { usdc?: string; appId?: string; onStarted: (o: CashoutOrder) => void } } = {}) {
  const { address, state, reload } = useStellarState()
  const [opts, setOpts] = useState<Awaited<ReturnType<typeof cashout.options>> | null>(null)
  // Pay hands over a bank account number (and a naira amount) typed there.
  const [params] = useSearchParams()
  const [bankCode, setBankCode] = useState('')
  const [account, setAccount] = useState(/^\d{10}$/.test(params.get('account') ?? '') ? params.get('account')! : '')
  const [name, setName] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [amount, setAmount] = useState(params.get('ngn')?.replace(/[^\d.]/g, '') ?? '')
  const [busy, setBusy] = useState(false)
  const [orders, setOrders] = useState<CashoutOrder[]>([])

  const refresh = () => {
    if (address) cashout.list(address).then((r) => setOrders(r.items), () => {})
  }
  useEffect(() => {
    cashout.options().then(setOpts, () => setOpts({ enabled: false, reason: 'The Klyro server is not reachable.', banks: [], rate: null, feeBps: 0 }))
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  // An app asked to cash out about this much USDC: the naira for it, after Klyro's fee, rounded down.
  useEffect(() => {
    const usdc = Number(embedded?.usdc)
    if (!opts?.rate || !(usdc > 0) || amount) return
    setAmount(String(Math.floor(((usdc / (1 + opts.feeBps / 10_000)) * opts.rate) / 100) * 100))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts])
  // Follow orders in flight.
  const open = orders.filter((o) => !DONE.has(o.status))
  useEffect(() => {
    if (!address || !open.length) return
    const t = setInterval(() => Promise.all(open.map((o) => cashout.get(address, o.id))).then(() => refresh(), () => {}), 10_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, open.map((o) => o.id + o.status).join()])
  // The bank's name for the account, as soon as all 10 digits are in.
  useEffect(() => {
    setName(null)
    if (!address || !bankCode || !/^\d{10}$/.test(account)) return
    let live = true
    setChecking(true)
    cashout
      .verifyBank(address, { bankCode, accountNumber: account })
      .then(
        (r) => live && setName(r.accountName),
        (e: Error) => live && toast.error('Account not found', e.message),
      )
      .finally(() => live && setChecking(false))
    return () => {
      live = false
    }
  }, [address, bankCode, account])

  if (!address || !opts) return embedded ? <SkeletonPanel rows={4} /> : <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]"><SkeletonPanel rows={4} /><SkeletonPanel rows={3} /></div>
  if (!opts.enabled)
    return (
      <Panel label="Cash out" aside={<Banknote className="size-3.5 text-dim" />}>
        <p className="p-5 text-sm text-dim">{opts.reason}</p>
      </Panel>
    )

  const ngn = Number(amount)
  const usdcEst = opts.rate && ngn > 0 ? ngn / opts.rate : null
  const feeEst = usdcEst !== null ? (usdcEst * opts.feeBps) / 10_000 : null
  const usdcHeld = state ? Number(state.balances.USDC ?? 0) : null
  const short = usdcEst !== null && feeEst !== null && usdcHeld !== null && usdcEst + feeEst > usdcHeld
  const ready = !!name && ngn >= 100 && !busy && !short

  const go = async () => {
    setBusy(true)
    try {
      // The review opens at once; Klyro checks the bank and prices it meanwhile. Linq hears of the
      // cash-out only after the passkey payment reaches Klyro.
      const got: { q?: Awaited<ReturnType<typeof cashout.create>> } = {}
      const sent = await reviewStellarLater(async () => {
        const q = (got.q = await cashout.create(address, { bankCode, accountNumber: account, amountNgn: ngn, viaApp: embedded?.appId }))
        return { action: q.action, requestId: q.requestId }
      })
      const q = got.q
      if (!sent || !q) return
      const started = await cashout.deposit(address, q.order.id, sent.hash)
      toast.success('Cash-out started', `${naira(q.order.amountNgn)} to ${q.order.bank.name}`)
      if (embedded) return embedded.onStarted(started.order)
      setAmount('')
      reload()
      refresh()
    } catch (e) {
      toast.error('Cannot cash out', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={embedded ? 'space-y-4' : 'grid gap-5 lg:grid-cols-[1.2fr_1fr]'}>
      <Panel label="To a bank account" aside={<Banknote className="size-3.5 text-dim" />}>
        <div className="space-y-3 p-5">
          <label className="block">
            <span className="micro mb-1.5 block">Bank</span>
            <select value={bankCode} onChange={(e) => setBankCode(e.target.value)} className="h-11 w-full rounded-xl border border-line-strong bg-ink px-3 text-sm">
              <option value="">Choose a bank</option>
              {opts.banks.map((b) => (
                <option key={b.code} value={b.code}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <Field label="Account number" inputMode="numeric" maxLength={10} value={account} onChange={(e) => setAccount(e.target.value.replace(/\D/g, '').slice(0, 10))} />
          {checking && <Skeleton className="h-5 w-48" />}
          {name && (
            <p className="flex items-center gap-2 text-sm">
              <BadgeCheck className="size-4 text-acid-ink" /> {name}
            </p>
          )}
          <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="NGN" />
          {usdcEst !== null && (
            <p className="text-xs text-dim">
              About {usdcEst.toFixed(2)} USDC at {naira(opts.rate!)} per dollar{feeEst ? `, plus a Klyro fee of about ${feeEst.toFixed(4)} USDC (${opts.feeBps / 100}%)` : ''}. The exact amount is fixed when you continue.
            </p>
          )}
          <ErrorToast message={short && `Your account holds ${usdcHeld} USDC, which is not enough.`} title="Not enough USDC" settle={800} />
          <Button variant="primary" className="w-full" disabled={!ready} onClick={go}>
            {busy ? 'Working…' : 'Continue to review'}
          </Button>
          <p className="text-xs text-dim">Paid out by Linq. Your passkey signs a normal Klyro transfer, so your limits and lock still apply. If the bank payout fails, the USDC comes back to this account.</p>
        </div>
      </Panel>
      {!embedded && <Panel label="Recent cash-outs">
        <div className="space-y-2 p-5 text-sm">
          {orders.length === 0 && <p className="text-dim">No cash-outs yet. Each one shows here until the money reaches the bank.</p>}
          {orders.slice(0, 8).map((o) => (
            <div key={o.id} className="rounded-xl border border-line px-4 py-3">
              <p className="font-medium">
                {naira(o.amountNgn)} to {o.bank.name} ••{o.bank.accountLast4}
              </p>
              <p className="flex items-center gap-2 text-xs text-dim">
                <Dot tone={o.status === 'success' || o.status === 'refunded' ? 'acid' : o.status === 'failed' ? 'bad' : o.status === 'expired' ? 'dim' : 'warn'} />
                {LABEL[o.status]}
                {o.status === 'refunded' && o.refund ? ` · ${o.refund.amount} USDC` : ` · ${o.amountUsdc} USDC`}
              </p>
              {o.error && <p className="text-xs text-bad">{o.error}</p>}
            </div>
          ))}
        </div>
      </Panel>}
    </div>
  )
}
