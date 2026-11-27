import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown, Banknote, Check, CheckCircle2, IdCard, Landmark, Loader2, Lightbulb, Smartphone, Tv, Wifi } from 'lucide-react'
import { ServerNotice } from '../../components/Notice'
import { toast } from '../../components/Toast'
import { Button, CopyText, Field, PageHead, Panel, Segmented, cx } from '../../components/ui'
import { ApiError, useFeatures, useMock, explainApiError, linq, type BillProduct, type OfframpQuote, type OnrampOrder, type OnrampRate, type OnrampStatus } from '../../lib/api'
import { setState, useStore } from '../../lib/store'
import { usePortfolio } from '../../lib/hooks'
import { fmtUsd } from '../../lib/solana'

const ngn = (n: number) => `₦${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
const ngnShort = (n: number) => `₦${n.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 })}`
const fail = (e: unknown) => {
  const x = explainApiError(e)
  toast.error(x.title, x.body)
}

/* ---------------------------------------------------------------- Buy */

const ORDER_STATUS: Record<OnrampStatus['status'], string> = {
  pending: 'Waiting for your transfer',
  paid: 'Transfer received, sending USDC',
  completed: 'USDC delivered',
  expired: 'Expired',
  failed: 'Failed',
}

/** One-time customer record and NIN check that Linq needs before the first purchase. */
function VerifyIdentity() {
  const account = useStore((s) => s.account)!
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
      await linq.createCustomer({ customerRef: account.address, firstName: first.trim(), lastName: last.trim(), email: addr.trim(), phone })
      const r = await linq.verifyNin(account.address, nin)
      if (!r.verified) throw new Error('The NIN did not match these details.')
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
  const account = useStore((s) => s.account)!
  const verified = useStore((s) => s.nairaVerified)
  const [amount, setAmount] = useState('10000')
  const [rate, setRate] = useState<OnrampRate | null>(null)
  const [order, setOrder] = useState<OnrampOrder | null>(null)
  const [status, setStatus] = useState<OnrampStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const live = !!useFeatures()?.linq
  const test = !!useMock()?.naira

  useEffect(() => {
    if (live) linq.onrampRate('USDC').then(setRate).catch(fail)
  }, [live])

  // Poll the order until it settles.
  useEffect(() => {
    if (!order) return
    let stop = false
    let t: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const s = await linq.onrampStatus(order.orderId)
        if (stop) return
        setStatus(s)
        if (s.status === 'completed') {
          toast.success('USDC delivered', test ? `Test order: ${fmtUsd(s.amountUsdc)} USDC simulated. Nothing was sent to your wallet.` : `${fmtUsd(s.amountUsdc)} USDC is in your wallet.`)
          return
        }
        if (s.status === 'expired' || s.status === 'failed') return
      } catch {
        /* keep polling through brief network errors */
      }
      if (!stop) t = setTimeout(tick, 5000)
    }
    tick()
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [order, test])

  const n = Number(amount) || 0
  const usdc = rate ? Math.max(0, (n - rate.fee) / rate.rate) : null
  const tooLow = !!rate && n < rate.min
  const done = status?.status === 'completed'
  const step = done ? 3 : order ? 2 : verified ? 1 : 0
  const timeline = ['Verify your NIN once', 'Transfer naira to the account we show you', 'USDC lands in your wallet']
  const rateRows = [
    ['Rate', rate ? `${ngn(rate.rate)} per USDC` : '—'],
    ['Fee', rate ? ngn(rate.fee) : '—'],
    ['Limits', rate ? `${ngn(rate.min)} to ${ngn(rate.max)}` : '—'],
    ['Delivered to', 'Your vault, as USDC'],
  ]

  async function start() {
    setBusy(true)
    try {
      setStatus(null)
      setOrder(await linq.createOnramp({ customerRef: account.address, amountNgn: n, coin: 'USDC', walletAddress: account.vault, idempotencyKey: crypto.randomUUID() }))
      toast.success('Bank details ready', 'Transfer the exact amount before the timer runs out.')
    } catch (e) {
      // The provider forgot this customer (for example, a restarted test server): verify again.
      if (e instanceof ApiError && (e.code === 'customer_not_verified' || e.code === 'customer_not_found')) setState((s) => ({ ...s, nairaVerified: false }))
      fail(e)
    } finally {
      setBusy(false)
    }
  }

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
                {rate ? ngn(rate.rate) : '—'}
                <span className="ml-1 font-sans text-xs font-medium text-dim">/ USDC</span>
              </dd>
            </div>
            <div className="px-4">
              <dt className="micro">Fee</dt>
              <dd className="mt-0.5 whitespace-nowrap font-display text-lg font-semibold tracking-tight">{rate ? ngn(rate.fee) : '—'}</dd>
            </div>
            <div className="px-4">
              <dt className="micro">Limits</dt>
              <dd className="mt-0.5 whitespace-nowrap font-display text-lg font-semibold tracking-tight">{rate ? `${ngnShort(rate.min)}–${ngnShort(rate.max)}` : '—'}</dd>
            </div>
          </dl>
        }
      >
        Pay by bank transfer in naira. Linq converts it and sends USDC to your wallet.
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
                  value={amount ? Number(amount).toLocaleString() : ''}
                  onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
                  inputMode="numeric"
                  aria-label="Amount in naira"
                  className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none"
                />
                <span className="font-display text-xl font-semibold text-dim">NGN</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {[5000, 20000, 50000, 100000].map((v) => (
                  <button key={v} onClick={() => setAmount(String(v))} className="rounded-full border border-line-strong bg-panel px-3 py-1 text-xs font-medium hover:border-fg">
                    {ngn(v)}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative z-10 -my-4 flex justify-center">
              <span className="grid size-11 place-items-center rounded-full border-4 border-panel bg-fg text-ink">
                <ArrowDown className="size-4" />
              </span>
            </div>

            <div className="theme-dark rounded-3xl bg-panel p-5 text-fg sm:p-6">
              <p className="micro">You receive about</p>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold text-faint">$</span>
                <AnimatePresence mode="popLayout">
                  <motion.span key={usdc ?? 'none'} initial={{ y: 14, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -14, opacity: 0 }} className={cx('font-display text-6xl font-semibold tracking-tight', usdc === null && 'text-faint')}>
                    {usdc === null ? '0.00' : fmtUsd(usdc)}
                  </motion.span>
                </AnimatePresence>
                <span className="font-display text-xl font-semibold text-dim">USDC</span>
              </div>
              {tooLow && <p className="mt-2 text-sm text-warn">The minimum is {ngn(rate!.min)}.</p>}
            </div>

            {done ? (
              <Button variant="primary" className="mt-6 h-13 w-full text-base" onClick={() => (setOrder(null), setStatus(null))}>
                <Landmark className="size-5" /> Buy again
              </Button>
            ) : (
              <Button variant="primary" className="mt-6 h-13 w-full text-base" disabled={!live || !verified || busy || !rate || tooLow || !!order} onClick={start}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Landmark className="size-5" />}{' '}
                {order ? (status ? ORDER_STATUS[status.status] : 'Waiting for your transfer') : verified || !live ? 'Get bank details' : 'Verify your identity first'}
              </Button>
            )}
          </div>
        </Panel>

        <div className="space-y-5">
          {live && !verified && !order && <VerifyIdentity />}
          <AnimatePresence mode="wait">
            {order ? (
              <motion.div key="order" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}>
                <Panel label="Transfer exactly this amount">
                  <dl className="divide-y divide-line">
                    {[
                      ['Amount', ngn(order.amountNgn)],
                      ['Bank', order.bankName],
                      ['Account number', order.accountNumber],
                      ['Account name', order.accountName],
                    ].map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5">
                        <dt className="text-dim">{k}</dt>
                        <dd>{k === 'Account number' ? <CopyText value={v} className="text-base font-semibold" /> : <span className="font-medium">{v}</span>}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="flex items-center gap-2 border-t border-line px-5 py-3.5 text-sm">
                    {done ? <CheckCircle2 className="size-4 text-mint" /> : <Loader2 className="size-4 animate-spin text-dim" />}
                    <span className="font-medium">{status ? ORDER_STATUS[status.status] : 'Checking order…'}</span>
                  </p>
                  {test && <p className="border-t border-line px-5 py-3.5 text-sm text-warn">Test order. Don’t transfer: this account doesn’t exist. The order completes by itself in about a minute.</p>}
                  <p className="border-t border-line px-5 py-3.5 text-sm text-dim">Expires at {new Date(order.expiresAt).toLocaleTimeString()}.</p>
                </Panel>
              </motion.div>
            ) : (
              <motion.div key="rate" className="lg:hidden">
                <Panel label="Rate">
                  <dl className="divide-y divide-line">
                    {rateRows.map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5">
                        <dt className="text-dim">{k}</dt>
                        <dd className="text-right font-medium">{v}</dd>
                      </div>
                    ))}
                  </dl>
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

/** NIBSS bank codes. The server confirms the account name with Linq before any order. */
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
  const [quote, setQuote] = useState<OfframpQuote | null>(null)
  const [busy, setBusy] = useState(false)
  const [order, setOrder] = useState<{ orderId: string; depositAddress: string; memo?: string } | null>(null)
  const live = !!useFeatures()?.linq
  const test = !!useMock()?.naira
  const n = Number(amount) || 0

  useEffect(() => {
    setQuote(null)
    if (!live || !(n > 0)) return
    const t = setTimeout(() => linq.offrampQuote('USDC', n).then(setQuote).catch(fail), 400)
    return () => clearTimeout(t)
  }, [n, live])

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
    setBusy(true)
    try {
      setOrder(await linq.createOfframp({ coin: 'USDC', amount: n, bankCode: bank, accountNumber: acct, idempotencyKey: crypto.randomUUID() }))
      toast.success('Cash-out order created', 'Send the USDC to finish. The bank is paid once it arrives.')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const step = order ? 2 : name && quote ? 1 : 0
  const timeline = ['Rate locked for your amount', 'You send USDC from your wallet', 'Linq pays the bank account']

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
                <button onClick={() => h.usdc && setAmount(String(Math.floor(h.usdc * 100) / 100))} className="text-sm text-dim hover:text-fg">
                  Balance {h.usdc === null ? '—' : `${fmtUsd(h.usdc)} USDC`}
                </button>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold text-faint">$</span>
                <input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                  inputMode="decimal"
                  aria-label="Amount in USDC"
                  className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none"
                />
                <span className="font-display text-xl font-semibold text-dim">USDC</span>
              </div>
            </div>

            <div className="relative z-10 -my-4 flex justify-center">
              <span className="grid size-11 place-items-center rounded-full border-4 border-panel bg-fg text-ink">
                <ArrowDown className="size-4" />
              </span>
            </div>

            <div className="theme-dark rounded-3xl bg-panel p-5 text-fg sm:p-6">
              <p className="micro">Bank receives</p>
              <AnimatePresence mode="popLayout">
                <motion.p key={quote?.receiveNgn ?? 'none'} initial={{ y: 14, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -14, opacity: 0 }} className="mt-2 font-display text-6xl font-semibold tracking-tight">
                  {quote ? ngn(quote.receiveNgn) : <span className="text-faint">₦0.00</span>}
                </motion.p>
              </AnimatePresence>
            </div>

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

            <Button variant="primary" className="mt-6 h-13 w-full text-base" disabled={!live || busy || !quote || !name || !!order} onClick={submit}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Banknote className="size-5" />} {order ? 'Order created' : 'Cash out'}
            </Button>
          </div>
        </Panel>

        <div className="space-y-5">
          <Panel label="Payout">
            <dl className="divide-y divide-line">
              {[
                ['Rate', quote ? `${ngn(quote.rate)} per USDC` : '—'],
                ['Fee', quote ? ngn(quote.fee) : '—'],
                ['To', name ? `${name}, ${BANKS.find((b) => b.code === bank)?.name}` : '—'],
                ['Quote valid until', quote ? new Date(quote.expiresAt).toLocaleTimeString() : '—'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5">
                  <dt className="text-dim">{k}</dt>
                  <dd className="truncate text-right font-medium">{v}</dd>
                </div>
              ))}
            </dl>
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
              <div className="border-t border-line p-5 text-sm">
                {test && <p className="mb-3 text-warn">Test order. Don’t send USDC: this address belongs to Solana’s system program, and funds sent there are lost.</p>}
                <p className="text-dim">Send exactly {fmtUsd(n)} USDC to</p>
                <CopyText value={order.depositAddress} className="mt-1" />
                {order.memo && <p className="mt-2 text-dim">Memo: <span className="font-mono text-fg">{order.memo}</span></p>}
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
  const live = !!useFeatures()?.linq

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
              <p className="mt-3">Providers load from Linq once a server is set.</p>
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
