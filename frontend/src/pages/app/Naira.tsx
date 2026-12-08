import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown, Banknote, Check, CheckCircle2, IdCard, Landmark, Loader2, Lightbulb, RefreshCw, Smartphone, Tv, Wifi, XCircle } from 'lucide-react'
import { ServerNotice } from '../../components/Notice'
import { toast } from '../../components/Toast'
import { Button, CopyText, Field, PageHead, Panel, Segmented, cx } from '../../components/ui'
import { ApiError, useFeatures, useMock, explainApiError, linq, usdcToBase, baseToUsdc, koboToNgn, type BillProduct, type NgnKind, type NgnQuote, type NgnStatus, type NgnTerms } from '../../lib/api'
import { setState, useStore, type PendingNgnOrder } from '../../lib/store'
import { usePortfolio } from '../../lib/hooks'
import { fmtUsd } from '../../lib/solana'

const ngn = (n: number) => `₦${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
const ngnShort = (n: number) => `₦${n.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 })}`
const fail = (e: unknown) => {
  const x = explainApiError(e)
  toast.error(x.title, x.body)
}

/* ---------------------------------------------------------------- shared */

const STATUS_TEXT: Record<NgnKind, Record<NgnStatus, string>> = {
  onramp: {
    created: 'Order created',
    awaiting_payment: 'Waiting for your transfer',
    awaiting_deposit: 'Waiting for your transfer',
    processing: 'Transfer received, sending USDC',
    completed: 'USDC delivered',
    failed: 'Failed',
    expired: 'Expired',
    unknown: 'Checking with the naira provider…',
  },
  offramp: {
    created: 'Order created',
    awaiting_payment: 'Waiting for your USDC',
    awaiting_deposit: 'Waiting for your USDC',
    processing: 'USDC received, paying the bank',
    completed: 'Bank paid',
    failed: 'Failed',
    expired: 'Expired',
    unknown: 'Checking with the naira provider…',
  },
}
const SETTLED: NgnStatus[] = ['completed', 'failed', 'expired']

/** Friendly labels for the provider's pay-in fields. Unknown keys are shown as they come. */
const PAY_IN_LABEL: Record<string, string> = {
  bankName: 'Bank',
  accountNumber: 'Account number',
  accountName: 'Account name',
  depositAddress: 'Deposit address',
  memo: 'Memo',
  reference: 'Reference',
  note: 'Note',
}
const COPYABLE = new Set(['accountNumber', 'depositAddress', 'memo', 'reference'])
const label = (k: string) => PAY_IN_LABEL[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())

/** A quote with the client-side moment it lapses. */
type Locked = NgnQuote & { expiresAt: number }
const lock = (q: NgnQuote): Locked => ({ ...q, expiresAt: Date.now() + q.expiresInSec * 1000 })

/** Seconds left on a locked quote, ticking. */
function useCountdown(until: number | null) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!until) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [until])
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : null
}
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** Polls the open order for `kind` until it settles. The order survives a refresh through the store. */
function useOpenOrder(kind: NgnKind, onSettled: (s: NgnStatus) => void) {
  const pending = useStore((s) => s.nairaOrders[kind])
  const [status, setStatus] = useState<NgnStatus | null>(null)
  const settled = useRef(onSettled)
  settled.current = onSettled
  const ref = pending?.orderRef

  useEffect(() => {
    setStatus(null)
    if (!ref) return
    let stop = false
    let t: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const s = await linq.order(ref)
        if (stop) return
        setStatus(s.status)
        if (SETTLED.includes(s.status)) return settled.current(s.status)
      } catch (e) {
        // The server no longer knows this order: drop it rather than poll forever.
        if (e instanceof ApiError && e.code === 'order_not_found') return clear(kind)
        /* otherwise keep polling through brief network errors */
      }
      if (!stop) t = setTimeout(tick, 5000)
    }
    tick()
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [ref, kind])

  return { pending, status }
}
const save = (kind: NgnKind, o: PendingNgnOrder) => setState((s) => ({ ...s, nairaOrders: { ...s.nairaOrders, [kind]: o } }))
const clear = (kind: NgnKind) => setState((s) => ({ ...s, nairaOrders: { ...s.nairaOrders, [kind]: undefined } }))

function Rows({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="divide-y divide-line">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5">
          <dt className="shrink-0 text-dim">{k}</dt>
          <dd className="min-w-0 truncate text-right font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function PayIn({ payIn }: { payIn?: Record<string, string> }) {
  const entries = Object.entries(payIn ?? {})
  if (!entries.length) return <p className="px-5 py-3.5 text-sm text-dim">The naira provider hasn’t sent payment instructions yet. They appear here as soon as it does.</p>
  return <Rows rows={entries.map(([k, v]) => [label(k), COPYABLE.has(k) ? <CopyText value={v} className="text-base font-semibold" /> : v])} />
}

function StatusLine({ kind, status }: { kind: NgnKind; status: NgnStatus | null }) {
  const Icon = status === 'completed' ? CheckCircle2 : status === 'failed' || status === 'expired' ? XCircle : Loader2
  return (
    <p className="flex items-center gap-2 border-t border-line px-5 py-3.5 text-sm">
      <Icon className={cx('size-4', status === 'completed' ? 'text-mint' : status === 'failed' || status === 'expired' ? 'text-warn' : 'animate-spin text-dim')} />
      <span className="font-medium">{status ? STATUS_TEXT[kind][status] : 'Checking order…'}</span>
    </p>
  )
}

/** Verified NIN status, synced from the server so a new device or cleared storage needs no re-check. */
function useNairaVerified(live: boolean) {
  const verified = useStore((s) => s.nairaVerified)
  useEffect(() => {
    if (!live) return
    linq
      .customer()
      .then((c) => setState((s) => (s.nairaVerified === c.verified ? s : { ...s, nairaVerified: c.verified })))
      .catch(() => {}) // keep the cached value; ordering still checks on the server
  }, [live])
  return verified
}

/* ---------------------------------------------------------------- Buy */

/** One-time customer record and NIN check that the naira provider needs before the first purchase. */
function VerifyIdentity() {
  const mail = useStore((s) => s.email)
  const [first, setFirst] = useState('')
  const [last, setLast] = useState('')
  const [addr, setAddr] = useState(mail?.address ?? '')
  const [phone, setPhone] = useState('')
  const [nin, setNin] = useState('')
  const [busy, setBusy] = useState(false)
  const ok = first.trim() && last.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) && /^\d{10,14}$/.test(phone) && /^\d{11}$/.test(nin)

  async function submit() {
    setBusy(true)
    try {
      const c = await linq.createCustomer({ firstName: first.trim(), lastName: last.trim(), email: addr.trim(), phone })
      // The server already holds a verified record for this account: no need to send the NIN again.
      if (!c.verified) {
        const r = await linq.verifyNin(nin)
        if (!r.verified) throw new Error('The NIN did not match these details.')
      }
      setState((s) => ({ ...s, nairaVerified: true }))
      toast.success('Identity verified', 'You can buy USDC with naira now.')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel label="Verify your identity">
      <div className="space-y-4 p-5">
        <p className="text-sm leading-relaxed text-dim">Nigerian rules require a verified NIN before naira can buy crypto. You do this once.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" value={first} onChange={(e) => setFirst(e.target.value)} autoComplete="given-name" />
          <Field label="Last name" value={last} onChange={(e) => setLast(e.target.value)} autoComplete="family-name" />
        </div>
        <Field label="Email" type="email" value={addr} onChange={(e) => setAddr(e.target.value)} autoComplete="email" />
        <Field label="Phone" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} inputMode="numeric" autoComplete="tel" placeholder="08012345678" />
        <Field label="NIN" value={nin} maxLength={11} onChange={(e) => setNin(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="11 digits" />
        <Button variant="primary" className="h-12 w-full" disabled={!ok || busy} onClick={submit}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <IdCard className="size-4" />} Verify
        </Button>
      </div>
    </Panel>
  )
}

export function Buy() {
  const [amount, setAmount] = useState('10000')
  /** Indicative rate, fee and limits. The real rate is locked per order. */
  const [terms, setTerms] = useState<NgnTerms | null>(null)
  const [quote, setQuote] = useState<Locked | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const live = !!useFeatures()?.naira
  const verified = useNairaVerified(live)
  const test = !!useMock()?.naira
  const left = useCountdown(quote?.expiresAt ?? null)
  const expired = left === 0

  const { pending: order, status } = useOpenOrder('onramp', (s) => {
    if (s === 'completed') toast.success('USDC delivered', test ? 'Test order: nothing was sent to your wallet.' : `${fmtUsd(baseToUsdc(order!.amountUsdc))} USDC is in your wallet.`)
    else toast.error(s === 'expired' ? 'Order expired' : 'Order failed', 'No USDC was sent. Start a new order if you still want to buy.')
  })

  useEffect(() => {
    if (live) linq.terms('onramp').then(setTerms).catch(fail)
  }, [live])

  // A new amount needs a new quote.
  useEffect(() => setQuote(null), [amount])

  const n = Number(amount) || 0
  const rate = terms ? Number(terms.rate) : null
  const fee = terms ? koboToNgn(terms.feeNgnKobo) : 0
  // You pay value + fee, so the naira that buys USDC is what's left after the fee.
  const value = Math.max(0, n - fee)
  const usdc = quote ? baseToUsdc(quote.amountUsdc) : rate ? value / rate : null
  const range = terms && (value < koboToNgn(terms.minNgnKobo) || value > koboToNgn(terms.maxNgnKobo)) ? `Pay between ${ngn(koboToNgn(terms.minNgnKobo) + fee)} and ${ngn(koboToNgn(terms.maxNgnKobo) + fee)}, fee included.` : null
  const done = status === 'completed'
  const settled = !!status && SETTLED.includes(status)
  const step = done ? 3 : order ? 2 : verified ? 1 : 0
  const timeline = ['Verify your NIN once', 'Transfer naira to the account we show you', 'USDC lands in your wallet']

  /** Locks a rate for the USDC this naira buys. */
  async function getQuote() {
    if (!rate) return
    setBusy(true)
    try {
      const q = await linq.quote('onramp', BigInt(Math.floor((value / rate) * 1e6)))
      setTerms(q)
      setQuote(lock(q))
      setKey(crypto.randomUUID())
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function place() {
    if (!quote) return
    setBusy(true)
    try {
      const o = await linq.createOrder('onramp', { quoteId: quote.quoteId, idempotencyKey: key })
      save('onramp', { orderRef: o.orderRef, amountUsdc: quote.amountUsdc, amountNgnKobo: quote.amountNgnKobo, payIn: o.payIn, createdAt: Date.now() })
      setQuote(null)
      toast.success('Bank details ready', 'Transfer the exact amount shown.')
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'customer_not_verified' || e.code === 'customer_not_found')) setState((s) => ({ ...s, nairaVerified: false }))
      if (e instanceof ApiError && e.code === 'rate_out_of_date') setQuote(null)
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const action = order ? (
    settled ? (
      <Button variant="primary" className="mt-6 h-13 w-full text-base" onClick={() => clear('onramp')}>
        <Landmark className="size-5" /> {done ? 'Buy again' : 'Start a new order'}
      </Button>
    ) : (
      <Button variant="primary" className="mt-6 h-13 w-full text-base" disabled>
        <Loader2 className="size-4 animate-spin" /> {status ? STATUS_TEXT.onramp[status] : 'Waiting for your transfer'}
      </Button>
    )
  ) : quote && !expired ? (
    <Button variant="primary" className="mt-6 h-13 w-full text-base" disabled={busy} onClick={place}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Landmark className="size-5" />} Get bank details · {mmss(left ?? 0)}
    </Button>
  ) : (
    <Button variant="primary" className="mt-6 h-13 w-full text-base" disabled={!live || !verified || busy || !rate || !(value > 0) || !!range} onClick={getQuote}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : expired ? <RefreshCw className="size-5" /> : <Landmark className="size-5" />}{' '}
      {!live || verified ? (expired ? 'Quote expired, get a new one' : 'Lock the rate') : 'Verify your identity first'}
    </Button>
  )

  return (
    <>
      {/* On wide screens the rate sits in the header, sized to fit beside the title so the header keeps its height. */}
      <PageHead
        title="Buy with naira"
        actionsClass="hidden lg:flex"
        actions={
          <dl className="flex items-stretch divide-x divide-line rounded-2xl border border-line bg-panel py-2.5">
            <div className="px-4">
              <dt className="micro flex items-center gap-1.5">
                <span className={cx('size-1.5 rounded-full', rate ? (test ? 'bg-warn' : 'bg-mint') : 'bg-faint')} />
                {test ? 'Test rate' : 'Rate'}
              </dt>
              <dd className="mt-0.5 whitespace-nowrap font-display text-lg font-semibold tracking-tight">
                {rate ? ngn(rate) : '—'}
                <span className="ml-1 font-sans text-xs font-medium text-dim">/ USDC</span>
              </dd>
            </div>
            <div className="px-4">
              <dt className="micro">Fee</dt>
              <dd className="mt-0.5 whitespace-nowrap font-display text-lg font-semibold tracking-tight">{terms ? ngn(fee) : '—'}</dd>
            </div>
            <div className="px-4">
              <dt className="micro">Limits</dt>
              <dd className="mt-0.5 whitespace-nowrap font-display text-lg font-semibold tracking-tight">{terms ? `${ngnShort(koboToNgn(terms.minNgnKobo))}–${ngnShort(koboToNgn(terms.maxNgnKobo))}` : '—'}</dd>
            </div>
            <div className="px-4">
              <dt className="micro">Rate locked</dt>
              <dd className="mt-0.5 whitespace-nowrap font-display text-lg font-semibold tracking-tight">{quote && left ? mmss(left) : '—'}</dd>
            </div>
          </dl>
        }
      >
        Pay by bank transfer in naira. The naira provider converts it and sends USDC to your wallet.
      </PageHead>
      <ServerNotice />
      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <Panel>
          <div className="p-5 sm:p-7">
            <div className="rounded-3xl bg-raise p-5 sm:p-6">
              <p className="micro">You pay</p>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold text-faint">₦</span>
                <input
                  value={order ? koboToNgn(order.amountNgnKobo).toLocaleString() : amount ? Number(amount).toLocaleString() : ''}
                  onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
                  disabled={!!order}
                  inputMode="numeric"
                  aria-label="Amount in naira"
                  className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none disabled:opacity-100"
                />
                <span className="font-display text-xl font-semibold text-dim">NGN</span>
              </div>
              {!order && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {[5000, 20000, 50000, 100000].map((v) => (
                    <button key={v} onClick={() => setAmount(String(v))} className="rounded-full border border-line-strong bg-panel px-3 py-1 text-xs font-medium hover:border-fg">
                      {ngn(v)}
                    </button>
                  ))}
                </div>
              )}
              {quote && !order && <p className="mt-3 text-sm text-dim">Locked: transfer exactly {ngn(koboToNgn(quote.amountNgnKobo))}, including the {ngn(koboToNgn(quote.feeNgnKobo))} fee.</p>}
              {!quote && !order && range && <p className="mt-3 text-sm text-warn">{range}</p>}
            </div>

            <div className="relative z-10 -my-4 flex justify-center">
              <span className="grid size-11 place-items-center rounded-full border-4 border-panel bg-fg text-ink">
                <ArrowDown className="size-4" />
              </span>
            </div>

            <div className="theme-dark rounded-3xl bg-panel p-5 text-fg sm:p-6">
              <p className="micro">{order || quote ? 'You receive' : 'You receive about'}</p>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold text-faint">$</span>
                <AnimatePresence mode="popLayout">
                  {(() => {
                    const v = order ? baseToUsdc(order.amountUsdc) : usdc
                    return (
                      <motion.span key={v ?? 'none'} initial={{ y: 14, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -14, opacity: 0 }} className={cx('font-display text-6xl font-semibold tracking-tight', v === null && 'text-faint')}>
                        {v === null ? '0.00' : fmtUsd(v)}
                      </motion.span>
                    )
                  })()}
                </AnimatePresence>
                <span className="font-display text-xl font-semibold text-dim">USDC</span>
              </div>
            </div>

            {action}
          </div>
        </Panel>

        <div className="space-y-5">
          {live && !verified && !order && <VerifyIdentity />}
          <AnimatePresence mode="wait">
            {order ? (
              <motion.div key="order" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}>
                <Panel label="Transfer exactly this amount">
                  <Rows rows={[['Amount', <CopyText value={String(koboToNgn(order.amountNgnKobo))} display={ngn(koboToNgn(order.amountNgnKobo))} className="text-base font-semibold" />]]} />
                  <div className="border-t border-line">
                    <PayIn payIn={order.payIn} />
                  </div>
                  <StatusLine kind="onramp" status={status} />
                  {test && <p className="border-t border-line px-5 py-3.5 text-sm text-warn">Test order. Don’t transfer: this account doesn’t exist. The order completes by itself in about a minute.</p>}
                  <p className="border-t border-line px-5 py-3.5 text-sm text-dim">
                    Reference <span className="font-mono text-fg">{order.orderRef}</span>
                  </p>
                </Panel>
              </motion.div>
            ) : (
              <motion.div key="rate" className="lg:hidden">
                <Panel label="Rate">
                  <Rows
                    rows={[
                      ['Rate', rate ? `${ngn(rate)} per USDC` : '—'],
                      ['Fee', terms ? ngn(fee) : '—'],
                      ['Limits', terms ? `${ngn(koboToNgn(terms.minNgnKobo))} to ${ngn(koboToNgn(terms.maxNgnKobo))}` : '—'],
                      ['Rate locked for', quote && left ? mmss(left) : '—'],
                      ['Delivered to', 'Your vault, as USDC'],
                    ]}
                  />
                </Panel>
              </motion.div>
            )}
          </AnimatePresence>
          <Panel label="How it works">
            <ol className="space-y-4 p-5">
              {timeline.map((t, i) => (
                <li key={t} className="flex items-center gap-3">
                  <span className={cx('grid size-8 shrink-0 place-items-center rounded-full font-display text-sm font-semibold transition-colors', i < step ? 'bg-mint text-white' : i === step ? 'bg-acid text-on-acid' : 'bg-raise text-faint')}>
                    {i < step ? <Check className="size-4" strokeWidth={3} /> : i + 1}
                  </span>
                  <span className={i > step ? 'text-dim' : 'font-medium'}>{t}</span>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
      </div>
    </>
  )
}

/* ---------------------------------------------------------------- Cash out */

/** NIBSS bank codes. The server confirms the account name with the naira provider before any order. */
const BANKS = [
  { code: '044', name: 'Access Bank' },
  { code: '058', name: 'GTBank' },
  { code: '057', name: 'Zenith Bank' },
  { code: '011', name: 'First Bank' },
  { code: '033', name: 'UBA' },
  { code: '070', name: 'Fidelity Bank' },
  { code: '032', name: 'Union Bank' },
  { code: '232', name: 'Sterling Bank' },
  { code: '035', name: 'Wema Bank' },
  { code: '214', name: 'FCMB' },
  { code: '050', name: 'Ecobank' },
  { code: '221', name: 'Stanbic IBTC' },
  { code: '076', name: 'Polaris Bank' },
  { code: '082', name: 'Keystone Bank' },
  { code: '50211', name: 'Kuda' },
  { code: '999992', name: 'OPay' },
  { code: '999991', name: 'PalmPay' },
  { code: '50515', name: 'Moniepoint' },
]

export function CashOut() {
  const account = useStore((s) => s.account)!
  const h = usePortfolio(account.vault)
  const [amount, setAmount] = useState('25')
  const [bank, setBank] = useState('')
  const [acct, setAcct] = useState('')
  const [name, setName] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [terms, setTerms] = useState<NgnTerms | null>(null)
  const [quote, setQuote] = useState<Locked | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const live = !!useFeatures()?.naira
  const verified = useNairaVerified(live)
  const test = !!useMock()?.naira
  const base = usdcToBase(amount)
  const left = useCountdown(quote?.expiresAt ?? null)
  const expired = left === 0

  const { pending: order, status } = useOpenOrder('offramp', (s) => {
    if (s === 'completed') toast.success('Bank paid', `${ngn(koboToNgn(order!.amountNgnKobo))} is on its way to ${order!.bank ?? 'your bank'}.`)
    else toast.error(s === 'expired' ? 'Order expired' : 'Order failed', 'The naira provider did not pay out. Contact support with the reference if you already sent USDC.')
  })

  useEffect(() => {
    if (live) linq.terms('offramp').then(setTerms).catch(fail)
  }, [live])

  // Limits apply to the USDC's naira value before the fee.
  const value = terms ? baseToUsdc(base) * Number(terms.rate) : null
  const range = terms && value !== null && base > 0n && (value < koboToNgn(terms.minNgnKobo) || value > koboToNgn(terms.maxNgnKobo)) ? `Sell between ${fmtUsd(koboToNgn(terms.minNgnKobo) / Number(terms.rate))} and ${fmtUsd(koboToNgn(terms.maxNgnKobo) / Number(terms.rate))} USDC.` : null

  async function refreshQuote() {
    try {
      const q = await linq.quote('offramp', base)
      setQuote(lock(q))
      setKey(crypto.randomUUID())
    } catch (e) {
      fail(e)
    }
  }

  // Re-quote (debounced) whenever the amount changes.
  useEffect(() => {
    setQuote(null)
    if (!live || order || base <= 0n || range || !terms) return
    const t = setTimeout(refreshQuote, 400)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, live, order, range, terms])

  useEffect(() => {
    setName(null)
    if (!live || !bank || !/^\d{10}$/.test(acct)) return
    setChecking(true)
    linq
      .verifyBank(bank, acct)
      .then((r) => setName(r.accountName))
      .catch(fail)
      .finally(() => setChecking(false))
  }, [bank, acct, live])

  async function submit() {
    if (!quote || !name) return
    setBusy(true)
    try {
      const o = await linq.createOrder('offramp', { quoteId: quote.quoteId, idempotencyKey: key, bankCode: bank, accountNumber: acct })
      save('offramp', { orderRef: o.orderRef, amountUsdc: quote.amountUsdc, amountNgnKobo: quote.amountNgnKobo, payIn: o.payIn, bank: `${name}, ${BANKS.find((b) => b.code === bank)?.name}`, createdAt: Date.now() })
      setQuote(null)
      toast.success('Cash-out order created', 'Send the USDC to finish. The bank is paid once it arrives.')
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'customer_not_verified' || e.code === 'customer_not_found')) setState((s) => ({ ...s, nairaVerified: false }))
      if (e instanceof ApiError && e.code === 'rate_out_of_date') setQuote(null)
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const settled = !!status && SETTLED.includes(status)
  const step = order ? (status === 'completed' ? 3 : status === 'processing' ? 2 : 1) : 0
  const timeline = ['Rate locked for your amount', 'You send USDC from your wallet', 'The naira provider pays the bank account']
  const receive = order ? koboToNgn(order.amountNgnKobo) : quote ? koboToNgn(quote.amountNgnKobo) : null

  return (
    <>
      <PageHead title="Cash out">Sell USDC and get naira in any Nigerian bank account, usually within minutes.</PageHead>
      <ServerNotice />
      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <Panel>
          <div className="p-5 sm:p-7">
            <div className="rounded-3xl bg-raise p-5 sm:p-6">
              <div className="flex items-center justify-between">
                <p className="micro">You sell</p>
                <button onClick={() => h.usdc && !order && setAmount(String(Math.floor(h.usdc * 100) / 100))} className="text-sm text-dim hover:text-fg">
                  Balance {h.usdc === null ? '—' : `${fmtUsd(h.usdc)} USDC`}
                </button>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold text-faint">$</span>
                <input
                  value={order ? String(baseToUsdc(order.amountUsdc)) : amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                  disabled={!!order}
                  inputMode="decimal"
                  aria-label="Amount in USDC"
                  className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none disabled:opacity-100"
                />
                <span className="font-display text-xl font-semibold text-dim">USDC</span>
              </div>
              {!order && range && <p className="mt-3 text-sm text-warn">{range}</p>}
            </div>

            <div className="relative z-10 -my-4 flex justify-center">
              <span className="grid size-11 place-items-center rounded-full border-4 border-panel bg-fg text-ink">
                <ArrowDown className="size-4" />
              </span>
            </div>

            <div className="theme-dark rounded-3xl bg-panel p-5 text-fg sm:p-6">
              <p className="micro">Bank receives</p>
              <AnimatePresence mode="popLayout">
                <motion.p key={receive ?? 'none'} initial={{ y: 14, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -14, opacity: 0 }} className="mt-2 font-display text-6xl font-semibold tracking-tight">
                  {receive !== null ? ngn(receive) : <span className="text-faint">₦0.00</span>}
                </motion.p>
              </AnimatePresence>
            </div>

            {!order && (
              <>
                <div className="mt-6 grid gap-4 sm:grid-cols-2">
                  <label className="block">
                    <span className="micro mb-1.5 block">Bank</span>
                    <select
                      value={bank}
                      onChange={(e) => setBank(e.target.value)}
                      className="h-11 w-full rounded-xl border border-line-strong bg-ink px-3 text-[14px] focus:border-acid-ink focus:outline-none"
                    >
                      <option value="">Choose your bank</option>
                      {BANKS.map((b) => (
                        <option key={b.code} value={b.code}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Field label="Account number" value={acct} maxLength={10} onChange={(e) => setAcct(e.target.value.replace(/\D/g, ''))} placeholder="10 digits" inputMode="numeric" />
                </div>
                <AnimatePresence>
                  {(checking || name) && (
                    <motion.p initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="mt-3 flex items-center gap-2 text-sm">
                      {checking ? <Loader2 className="size-4 animate-spin text-dim" /> : <CheckCircle2 className="size-4 text-mint" />}
                      {checking ? 'Checking account…' : <span className="font-medium">{name}</span>}
                    </motion.p>
                  )}
                </AnimatePresence>
              </>
            )}

            {order ? (
              <Button variant="primary" className="mt-6 h-13 w-full text-base" disabled={!settled} onClick={() => clear('offramp')}>
                {settled ? <Banknote className="size-5" /> : <Loader2 className="size-4 animate-spin" />} {settled ? 'Cash out again' : status ? STATUS_TEXT.offramp[status] : 'Order created'}
              </Button>
            ) : expired ? (
              <Button variant="primary" className="mt-6 h-13 w-full text-base" onClick={refreshQuote}>
                <RefreshCw className="size-5" /> Quote expired, get a new one
              </Button>
            ) : (
              <Button variant="primary" className="mt-6 h-13 w-full text-base" disabled={!live || busy || !quote || !name || !!range || (live && !verified)} onClick={submit}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Banknote className="size-5" />} {live && !verified ? 'Verify your identity on Buy first' : 'Cash out'}
              </Button>
            )}
          </div>
        </Panel>

        <div className="space-y-5">
          <Panel label="Payout">
            <Rows
              rows={[
                ['Rate', quote || terms ? `${ngn(Number((quote ?? terms)!.rate))} per USDC` : '—'],
                ['Fee', quote || terms ? ngn(koboToNgn((quote ?? terms)!.feeNgnKobo)) : '—'],
                ['Limits', terms ? `${ngn(koboToNgn(terms.minNgnKobo))} to ${ngn(koboToNgn(terms.maxNgnKobo))}` : '—'],
                ['To', order?.bank ?? (name ? `${name}, ${BANKS.find((b) => b.code === bank)?.name}` : '—')],
                ['Quote valid for', quote && left ? mmss(left) : '—'],
              ]}
            />
          </Panel>
          <Panel label="How it works">
            <ol className="space-y-4 p-5">
              {timeline.map((t, i) => (
                <li key={t} className="flex items-center gap-3">
                  <motion.span
                    animate={{ scale: i < step ? [1, 1.15, 1] : 1 }}
                    className={cx('grid size-8 shrink-0 place-items-center rounded-full font-display text-sm font-semibold transition-colors', i < step ? 'bg-mint text-white' : i === step ? 'bg-acid text-on-acid' : 'bg-raise text-faint')}
                  >
                    {i < step ? <Check className="size-4" strokeWidth={3} /> : i + 1}
                  </motion.span>
                  <span className={i > step ? 'text-dim' : 'font-medium'}>{t}</span>
                </li>
              ))}
            </ol>
            {order && (
              <div className="border-t border-line text-sm">
                {test && <p className="px-5 pt-5 text-warn">Test order. Don’t send USDC: this address belongs to Solana’s system program, and funds sent there are lost.</p>}
                <p className="px-5 pt-5 text-dim">Send exactly {fmtUsd(baseToUsdc(order.amountUsdc))} USDC using these details.</p>
                <PayIn payIn={order.payIn} />
                <StatusLine kind="offramp" status={status} />
                <p className="border-t border-line px-5 py-3.5 text-dim">
                  Reference <span className="font-mono text-fg">{order.orderRef}</span>
                </p>
              </div>
            )}
          </Panel>
        </div>
      </div>
    </>
  )
}

/* ---------------------------------------------------------------- Bills */

const cats = [
  { value: 'airtime', label: 'Airtime', icon: Smartphone },
  { value: 'data', label: 'Data', icon: Wifi },
  { value: 'electricity', label: 'Electricity', icon: Lightbulb },
  { value: 'cable', label: 'Cable TV', icon: Tv },
] as const

export function Bills() {
  const account = useStore((s) => s.account)!
  const [cat, setCat] = useState<BillProduct['category']>('airtime')
  const [items, setItems] = useState<BillProduct[] | null>(null)
  const [pick, setPick] = useState<BillProduct | null>(null)
  const [customer, setCustomer] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const live = !!useFeatures()?.naira

  useEffect(() => {
    setItems(null)
    setPick(null)
    if (live) linq.billCatalog(cat).then(setItems).catch((e) => (setItems([]), fail(e)))
  }, [cat, live])

  async function pay() {
    if (!pick) return
    setBusy(true)
    try {
      const r = await linq.payBill({ productId: pick.id, customerId: customer, amountNgn: pick.amountNgn ?? Number(amount), refundAddress: account.vault, idempotencyKey: crypto.randomUUID() })
      toast.success('Bill paid', r.token ? `Token: ${r.token}` : `Order ${r.orderId} · ${r.status}`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const C = cats.find((c) => c.value === cat)!
  return (
    <>
      <PageHead title="Bills and airtime">Pay for airtime, data, electricity and cable TV from your wallet balance.</PageHead>
      <ServerNotice />
      <div className="mb-5">
        <Segmented value={cat} onChange={setCat} options={cats.map((c) => ({ value: c.value, label: c.label }))} />
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_minmax(0,380px)]">
        <Panel label="Providers">
          {!live ? (
            <div className="flex flex-col items-center p-10 text-center text-dim">
              <C.icon className="size-8" strokeWidth={1.4} />
              <p className="mt-3">Providers load from the naira provider once a server is set.</p>
            </div>
          ) : !items ? (
            <div className="grid place-items-center p-10 text-dim">
              <Loader2 className="size-5 animate-spin" />
            </div>
          ) : (
            <ul className="grid gap-2 p-3 sm:grid-cols-2">
              {items.map((p) => (
                <li key={p.id}>
                  <button onClick={() => setPick(p)} className={cx('w-full rounded-xl border p-3 text-left transition-colors', pick?.id === p.id ? 'border-fg bg-acid/15' : 'border-line hover:border-line-strong')}>
                    <span className="block font-medium">{p.provider}</span>
                    <span className="block text-sm text-dim">{p.name}{p.amountNgn ? ` · ${ngn(p.amountNgn)}` : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel label="Pay">
          <div className="space-y-4 p-5">
            <Field label={cat === 'electricity' ? 'Meter number' : cat === 'cable' ? 'Smartcard number' : 'Phone number'} value={customer} onChange={(e) => setCustomer(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
            {!pick?.amountNgn && <Field label="Amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} suffix="NGN" inputMode="numeric" />}
            <Button variant="primary" className="h-12 w-full" disabled={!live || !pick || !customer || busy} onClick={pay}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <C.icon className="size-4" />} Pay {pick?.provider ?? ''}
            </Button>
          </div>
        </Panel>
      </div>
    </>
  )
}
