/** Cashing out USDC to a Nigerian bank account. */
import { Busy } from '../../components/Spin'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeftRight, BadgeCheck, Banknote } from 'lucide-react'
import { reviewStellarLater } from '../../components/StellarReview'
import { useStellarState } from '../../components/StellarGate'
import { Button, Field, Panel, Skeleton, SkeletonPanel } from '../../components/ui'
import { nairaChanged } from '../../lib/nairaStatus'
import { toast, ErrorToast } from '../../components/Toast'
import { cashout, cashoutFeeOf } from '../../lib/stellar'
import { problemOf, type ConnectProblem } from '../../lib/connectResult'
import { BankPicker } from '../../components/BankPicker'
import { rememberBank } from '../../lib/banks'

const naira = (n: number | string) => `₦${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`

/** What a Connect app hears about its cash-out. */
export interface CashOutSubmitted {
  status: 'submitted'
  orderId: string
  naira: string
  usdc: string
  txHash: string
}
export type CashOutProblem = ConnectProblem

/**
 * `embedded`: inside the Klyro Connect popup, opened by an app's cashOut(). `usdc` pre-fills the
 * naira for about that much USDC (Klyro's fee included).
 *   onSubmitted  the USDC is sent and the cash-out started: as the success screen appears
 *   onFailed     paid, but the cash-out could not start (Klyro refunded it): as that screen appears
 *   onProblem    an attempt failed before anything was sent (bank lookup, quote, passkey); the person may retry
 *   onDone       the person tapped Done
 */
export function CashOutFlow({
  embedded,
}: {
  embedded?: { usdc?: string; appId?: string; onSubmitted: (r: CashOutSubmitted) => void; onFailed: (p: CashOutProblem) => void; onProblem: (p: CashOutProblem) => void; onDone: () => void }
} = {}) {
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
  useEffect(() => {
    cashout.options().then((o) => setOpts(embedded ? { ...o, feeMinUsdc: 0 } : o), () => setOpts({ enabled: false, reason: 'The Klyro server is not reachable.', banks: [], rate: null, feeBps: 0 }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  // An app asked to cash out about this much USDC: the naira for it, after Klyro's fee, rounded down.
  // Never more than the wallet holds: the app's own withdrawal may not have arrived yet.
  const held = state ? Number(state.balances.USDC ?? 0) : null
  useEffect(() => {
    const asked = Number(embedded?.usdc)
    if (!opts?.rate || !(asked > 0) || held === null || amount) return
    const spend = Math.min(asked, held)
    const ngn = Math.floor((Math.min(spend / (1 + opts.feeBps / 10_000), spend - cashoutFeeOf(0, opts)) * opts.rate) / 100) * 100
    if (ngn >= 100) setAmount(String(ngn))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts, held === null])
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
        (e: Error) => {
          if (!live) return
          embedded?.onProblem({ code: 'bank_lookup_failed', message: e.message })
          toast.error('Account not found', e.message)
        },
      )
      .finally(() => live && setChecking(false))
    return () => {
      live = false
    }
  }, [address, bankCode, account])

  if (!address || !opts) return <SkeletonPanel rows={4} />
  if (!opts.enabled)
    return (
      <Panel label="Cash out" aside={<Banknote className="size-3.5 text-dim" />}>
        <p className="p-5 text-sm text-dim">{opts.reason}</p>
      </Panel>
    )

  const ngn = Number(amount)
  const usdcEst = opts.rate && ngn > 0 ? ngn / opts.rate : null
  const feeEst = usdcEst !== null ? cashoutFeeOf(usdcEst, opts) : null
  const usdcHeld = held
  const short = usdcEst !== null && feeEst !== null && usdcHeld !== null && usdcEst + feeEst > usdcHeld
  const xlmHeld = state ? Number(state.balances.XLM ?? 0) : 0
  // Cash-outs pay out USDC only. With little or no USDC, point them to Swap (XLM → USDC) first.
  const needSwap = usdcHeld !== null && (usdcHeld < 0.01 || short)
  const usdc = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 4 })
  // The app asked for more than the wallet holds: most likely its withdrawal to Klyro is still on its way.
  const askedMore = embedded?.usdc && usdcHeld !== null && Number(embedded.usdc) > usdcHeld ? Number(embedded.usdc) : null
  const why = !bankCode
    ? 'Pick your bank.'
    : !/^\d{10}$/.test(account)
      ? 'Enter your 10-digit account number.'
      : checking
        ? 'Checking the account name…'
        : !name
          ? "That account wasn't found. Check the bank and number."
          : !opts.rate
            ? "Getting today's naira rate…"
            : !(ngn >= 100)
              ? 'The smallest cash-out is ₦100.'
              : short
                ? `Not enough USDC: you have ${usdc(usdcHeld!)}, this needs about ${usdc(usdcEst! + feeEst!)}. Swap to USDC first.`
                : null

  const go = async () => {
    setBusy(true)
    try {
      // The review opens at once; Klyro checks the bank and prices it meanwhile. Linq hears of the
      // cash-out only after the passkey payment reaches Klyro.
      const got: { q?: Awaited<ReturnType<typeof cashout.create>> } = {}
      const sent = await reviewStellarLater(
        async () => {
          const q = (got.q = await cashout.create(address, { bankCode, accountNumber: account, amountNgn: ngn, viaApp: embedded?.appId }))
          rememberBank(bankCode)
          return { action: q.action, requestId: q.requestId }
        },
        {
          // Report as soon as it is confirmed, while the success screen shows: not when Done is tapped.
          onSent: (r) => {
            const q = got.q
            if (!embedded || !q) return
            if (r.outcome && !r.outcome.ok)
              embedded.onFailed({ code: r.outcome.status === 'refunded' ? 'payout_refunded' : 'payout_failed', message: r.outcome.error ?? 'The cash-out could not start. Nothing was paid to the bank.' })
            else embedded.onSubmitted({ status: 'submitted', orderId: q.order.id, naira: String(q.order.amountNgn), usdc: q.action.type === 'transfer' ? q.action.amount : String(q.order.amountUsdc), txHash: r.hash })
          },
          onSignError: (e) => embedded?.onProblem(problemOf(e, 'cashout_failed')),
        },
      )
      const q = got.q
      if (!sent || !q) return
      if (embedded) return embedded.onDone()
      const started = await cashout.deposit(address, q.order.id, sent.hash)
      if (started.order.status === 'refunded' || started.order.status === 'failed') toast.error('Cash-out did not start', started.order.error ?? 'Nothing was paid to the bank.')
      else toast.success('Cash-out started', `${naira(q.order.amountNgn)} to ${q.order.bank.name}`)
      setAmount('')
      reload()
      nairaChanged()
    } catch (e) {
      embedded?.onProblem(problemOf(e, 'cashout_failed'))
      toast.error('Cannot cash out', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <Panel label="Send to a bank account" aside={<Banknote className="size-3.5 text-dim" />}>
        <div className="space-y-3 p-5">
          <BankPicker banks={opts.banks} value={bankCode} onChange={setBankCode} />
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
              About {usdcEst.toFixed(2)} USDC at {naira(opts.rate!)} per dollar{feeEst ? `, plus a Klyro fee of about ${feeEst.toFixed(4)} USDC (${opts.feeBps / 100}%${opts.feeMinUsdc ? `, at least ${opts.feeMinUsdc}` : ''})` : ''}. The exact amount is fixed when you continue.
            </p>
          )}
          {askedMore !== null && (
            <p className="rounded-xl bg-raise px-4 py-3 text-sm text-dim">
              The app asked to cash out {usdc(askedMore)} USDC, but your Klyro wallet holds {usdc(usdcHeld!)} USDC. If you just withdrew from the app and it is still waiting for review, cash out here once the USDC arrives.
            </p>
          )}
          {needSwap && askedMore === null && (
            <div className="rounded-xl bg-raise px-4 py-3 text-sm text-dim">
              <p>
                Cash-outs are paid from USDC, and your Klyro wallet holds {usdc(usdcHeld!)} USDC.{' '}
                {xlmHeld > 1 ? `Swap some of your ${usdc(xlmHeld)} XLM to USDC first, then come back here.` : 'Swap another token to USDC, or add USDC to your wallet first.'}
              </p>
              {!embedded && (
                <Link to="/app/swap" className="mt-2 inline-flex h-9 items-center gap-2 rounded-full bg-fg px-4 text-sm font-medium text-ink">
                  <ArrowLeftRight className="size-4" /> Swap to USDC
                </Link>
              )}
            </div>
          )}
          <ErrorToast message={short && askedMore === null && !needSwap && `Your Klyro wallet holds ${usdc(usdcHeld!)} USDC; this needs about ${usdc(usdcEst! + feeEst!)} USDC.`} title="Not enough USDC" settle={800} />
          <Button variant="primary" className="w-full" disabled={busy} why={why} onClick={go}>
            {busy ? <Busy>Working…</Busy> : 'Continue to review'}
          </Button>
          <p className="text-xs text-dim">Paid out to your bank. Your fingerprint or face signs a normal Klyro transfer, so your limits and lock still apply. If the bank payout fails, the USDC comes back to this account.</p>
        </div>
      </Panel>
    </div>
  )
}
