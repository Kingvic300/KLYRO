import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeftRight, BadgeCheck, Banknote, Check, Clock3, Undo2, X } from 'lucide-react'
import { reviewStellarLater } from '../../components/StellarReview'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { Button, Field, PageHead, Panel, Segmented, Skeleton, SkeletonPanel, cx } from '../../components/ui'
import { toast, ErrorToast } from '../../components/Toast'
import { cashout, type CashoutOrder } from '../../lib/stellar'
import { problemOf, type ConnectProblem } from '../../lib/connectResult'
import { Select } from '../../components/Select'

const LABEL: Record<CashoutOrder['status'], string> = {
  awaiting_deposit: 'Waiting for your transfer',
  deposited: 'Sent, waiting for the bank',
  processing: 'Paying your bank',
  success: 'Paid to your bank',
  refund_due: 'Payout failed, refunding',
  refunding: 'Refunding to your account',
  refunded: 'Refunded',
  failed: 'Failed',
  expired: 'Expired',
}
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
  const [historyKey, setHistoryKey] = useState(0)
  const refresh = () => setHistoryKey((k) => k + 1)
  useEffect(() => {
    cashout.options().then(setOpts, () => setOpts({ enabled: false, reason: 'The Klyro server is not reachable.', banks: [], rate: null, feeBps: 0 }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  // An app asked to cash out about this much USDC: the naira for it, after Klyro's fee, rounded down.
  // Never more than the wallet holds: the app's own withdrawal may not have arrived yet.
  const held = state ? Number(state.balances.USDC ?? 0) : null
  useEffect(() => {
    const asked = Number(embedded?.usdc)
    if (!opts?.rate || !(asked > 0) || held === null || amount) return
    const ngn = Math.floor(((Math.min(asked, held) / (1 + opts.feeBps / 10_000)) * opts.rate) / 100) * 100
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
      // The review opens at once; Klyro checks the bank and prices it meanwhile. Paycrest hears of the
      // cash-out only after the passkey payment reaches Klyro.
      const got: { q?: Awaited<ReturnType<typeof cashout.create>> } = {}
      const sent = await reviewStellarLater(
        async () => {
          const q = (got.q = await cashout.create(address, { bankCode, accountNumber: account, amountNgn: ngn, viaApp: embedded?.appId }))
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
      refresh()
    } catch (e) {
      embedded?.onProblem(problemOf(e, 'cashout_failed'))
      toast.error('Cannot cash out', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={embedded ? 'space-y-4' : 'grid gap-5 lg:grid-cols-[1.2fr_1fr]'}>
      <Panel label="To a bank account" aside={<Banknote className="size-3.5 text-dim" />}>
        <div className="space-y-3 p-5">
          <Select label="Bank" placeholder="Choose a bank" value={bankCode} onChange={setBankCode} options={opts.banks.map((b) => ({ value: b.code, label: b.name }))} />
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
            {busy ? 'Working…' : 'Continue to review'}
          </Button>
          <p className="text-xs text-dim">Paid out by Paycrest. Your passkey signs a normal Klyro transfer, so your limits and lock still apply. If the bank payout fails, the USDC comes back to this account.</p>
        </div>
      </Panel>
      {!embedded && <CashoutHistory address={address} reloadKey={historyKey} />}
    </div>
  )
}


type Filter = 'all' | 'active' | 'paid' | 'refunded'
const PAGE = 20
const TONE: Record<CashoutOrder['status'], 'ok' | 'wait' | 'back' | 'bad'> = {
  awaiting_deposit: 'wait',
  deposited: 'wait',
  processing: 'wait',
  refund_due: 'wait',
  refunding: 'wait',
  success: 'ok',
  refunded: 'back',
  failed: 'bad',
  expired: 'back',
}
const CHIP = {
  ok: { cls: 'bg-mint/12 text-mint', Icon: Check },
  wait: { cls: 'bg-warn/12 text-warn', Icon: Clock3 },
  back: { cls: 'bg-raise text-dim', Icon: Undo2 },
  bad: { cls: 'bg-bad/12 text-bad', Icon: X },
}
const monthOf = (d: string) => new Date(d).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
const when = (d: string) => {
  const t = new Date(d)
  const today = new Date()
  const sameDay = t.toDateString() === today.toDateString()
  return sameDay ? `Today, ${t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

/** Every cash-out, newest first, a page at a time, grouped by month. Follows the ones in flight. */
export function CashoutHistory({ address, reloadKey }: { address: string; reloadKey: number }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [items, setItems] = useState<CashoutOrder[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [tick, setTick] = useState(0)
  const query = (before?: string) => `?limit=${PAGE}${filter === 'all' ? '' : `&status=${filter}`}${before ? `&before=${encodeURIComponent(before)}` : ''}`

  // The first page: on open, on a new filter, after a cash-out, and every 10s while one is in flight.
  useEffect(() => {
    let live = true
    cashout.list(address, query()).then(
      (r) => {
        if (!live) return
        // Keep pages already loaded below the first.
        setItems((old) => {
          if (!old || tick === 0) return r.items
          const ids = new Set(r.items.map((o) => o.id))
          return [...r.items, ...old.filter((o) => !ids.has(o.id) && o.createdAt < r.items[r.items.length - 1]?.createdAt)]
        })
        if (tick === 0) setCursor(r.nextCursor)
      },
      () => live && setItems((old) => old ?? []),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, filter, reloadKey, tick])
  useEffect(() => setTick(0), [filter, reloadKey])
  const inFlight = !!items?.some((o) => TONE[o.status] === 'wait')
  useEffect(() => {
    if (!inFlight) return
    const t = setInterval(() => setTick((n) => n + 1), 10_000)
    return () => clearInterval(t)
  }, [inFlight])

  const more = async () => {
    if (!cursor) return
    setLoadingMore(true)
    try {
      const r = await cashout.list(address, query(cursor))
      setItems((old) => [...(old ?? []), ...r.items.filter((o) => !old?.some((x) => x.id === o.id))])
      setCursor(r.nextCursor)
    } catch (e) {
      toast.error('Could not load more', (e as Error).message)
    } finally {
      setLoadingMore(false)
    }
  }

  const groups: { month: string; rows: CashoutOrder[] }[] = []
  for (const o of items ?? []) {
    const m = monthOf(o.createdAt)
    if (groups[groups.length - 1]?.month !== m) groups.push({ month: m, rows: [] })
    groups[groups.length - 1].rows.push(o)
  }

  return (
    <Panel label="Cash-outs" aside={<Banknote className="size-3.5 text-dim" />}>
      <div className="border-b border-line px-5 py-3">
        <Segmented<Filter>
          value={filter}
          onChange={(f) => (setItems(null), setFilter(f))}
          options={[
            { value: 'all', label: 'All' },
            { value: 'active', label: 'In progress' },
            { value: 'paid', label: 'Paid' },
            { value: 'refunded', label: 'Refunded' },
          ]}
        />
      </div>
      <div className="max-h-[640px] overflow-y-auto">
        {items === null && (
          <div className="space-y-3 p-5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        )}
        {items?.length === 0 && (
          <p className="p-5 text-sm text-dim">{filter === 'all' ? 'No cash-outs yet. Each one shows here until the money reaches the bank.' : 'Nothing here.'}</p>
        )}
        {groups.map((g) => (
          <section key={g.month}>
            <p className="sticky top-0 z-[1] bg-panel/95 px-5 pt-4 pb-2 text-xs font-medium text-faint backdrop-blur">{g.month}</p>
            <ul className="divide-y divide-line">
              {g.rows.map((o) => {
                const tone = TONE[o.status]
                const { cls, Icon } = CHIP[tone]
                const usdc = o.status === 'refunded' && o.refund ? o.refund.amount : o.amountUsdc
                return (
                  <li key={o.id} className="flex items-start gap-3 px-5 py-3">
                    <span className={cx('mt-0.5 grid size-8 shrink-0 place-items-center rounded-full', cls)}>
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="truncate text-sm font-medium">
                          {naira(o.amountNgn)} <span className="font-normal text-dim">to {o.bank.name} ••{o.bank.accountLast4}</span>
                        </p>
                        <p className={cx('shrink-0 font-mono text-xs', tone === 'back' ? 'text-dim' : tone === 'ok' ? 'text-fg' : 'text-dim')}>
                          {tone === 'back' ? '+' : '−'}
                          {Number(usdc).toLocaleString(undefined, { maximumFractionDigits: 4 })} USDC
                        </p>
                      </div>
                      <p className="mt-0.5 text-xs text-dim">
                        <span className={cx(tone === 'wait' && 'text-warn', tone === 'bad' && 'text-bad', tone === 'ok' && 'text-mint')}>{LABEL[o.status]}</span> · {when(o.createdAt)}
                      </p>
                      {(o.status === 'refund_due' || o.status === 'refunding') && (
                        <p className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-warn/10 px-2.5 py-0.5 text-xs font-medium text-warn">
                          <Clock3 className="size-3" /> Back in your account in about 1–6 hours. Nothing to do.
                        </p>
                      )}
                      {o.error && <p className={cx('mt-1 text-xs', tone === 'bad' ? 'text-bad' : 'text-faint')}>{o.error}</p>}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
        {cursor && (
          <div className="p-4">
            <Button className="w-full" disabled={loadingMore} onClick={more}>
              {loadingMore ? 'Loading…' : 'Load more'}
            </Button>
          </div>
        )}
      </div>
    </Panel>
  )
}
