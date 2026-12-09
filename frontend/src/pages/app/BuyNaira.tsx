import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { SuccessScreen } from '../../components/SuccessScreen'
import { BadgeCheck, Check, Landmark, Loader2, ShoppingCart } from 'lucide-react'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { Button, CopyText, Dot, Field, PageHead, Panel, Skeleton, SkeletonPanel, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { cashout, onramp, type OnrampOrder } from '../../lib/stellar'
import { DatePicker } from '../../components/DatePicker'
import { Select } from '../../components/Select'

const LABEL: Record<OnrampOrder['status'], string> = {
  awaiting_payment: 'Waiting for your bank transfer',
  processing: 'Naira received, buying USDC',
  received: 'USDC on its way to your account',
  delivered: 'USDC in your account',
  failed: 'Failed',
  expired: 'Expired: no transfer arrived in time',
  refunding: 'Refunding your naira',
  refunded: 'Naira refunded',
}
const DONE = new Set<OnrampOrder['status']>(['delivered', 'failed', 'expired', 'refunded'])
/** Orders the person said they've paid, so the confirmation screen survives a reload. */
const SENT = 'klyro.onramp.sent'
const sentIds = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SENT) ?? '[]')
  } catch {
    return []
  }
}
const markSent = (id: string) => localStorage.setItem(SENT, JSON.stringify([...sentIds().filter((x) => x !== id), id].slice(-20)))

export const naira = (n: number | string) => `₦${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`

export default function BuyNaira() {
  return (
    <>
      <PageHead title="Buy">Pay naira by bank transfer and get USDC in your Klyro account. Verify your NIN once, then every purchase is one transfer.</PageHead>
      <StellarGate>
        <BuyFlow />
      </StellarGate>
    </>
  )
}

function BuyFlow() {
  const { address, reload } = useStellarState()
  const [opts, setOpts] = useState<Awaited<ReturnType<typeof onramp.options>> | null>(null)
  const [verified, setVerified] = useState<boolean | null>(null)
  const [orders, setOrders] = useState<OnrampOrder[] | null>(null)
  // A purchase that landed while this page was open: the full-screen moment, like a payment.
  const [landed, setLanded] = useState<OnrampOrder | null>(null)
  const [sent, setSent] = useState(sentIds)

  const refresh = () => {
    if (address) onramp.list(address).then((r) => setOrders(r.items), () => setOrders([]))
  }
  const loadOpts = () => onramp.options().then(setOpts, () => setOpts({ enabled: false, reason: 'The Klyro server is not reachable.', rate: null, feeBps: 0, minNgn: 0, maxNgn: 0 }))
  // No rate yet (the server was waking up, or the provider was slow): keep asking until there is one.
  useEffect(() => {
    if (!opts?.enabled || opts.rate) return
    const t = setTimeout(loadOpts, 4_000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts])
  useEffect(() => {
    loadOpts()
    if (address) onramp.customer(address).then((r) => setVerified(!!r.customer?.verified), () => setVerified(false))
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  // Follow orders in flight.
  const open = (orders ?? []).filter((o) => !DONE.has(o.status))
  useEffect(() => {
    if (!address || !open.length) return
    const t = setInterval(
      () =>
        Promise.all(open.map((o) => onramp.get(address, o.id))).then(
          (r) => {
            const done = r.find((x) => x.order.status === 'delivered')
            if (done) {
              reload()
              setLanded(done.order)
            }
            refresh()
          },
          () => {},
        ),
      10_000,
    )
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, open.map((o) => o.id + o.status).join()])

  if (!address || !opts || verified === null)
    return (
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <SkeletonPanel rows={4} />
        <SkeletonPanel rows={3} />
      </div>
    )
  if (!opts.enabled)
    return (
      <Panel label="Buy with naira" aside={<ShoppingCart className="size-3.5 text-dim" />}>
        <p className="p-5 text-sm text-dim">{opts.reason}</p>
      </Panel>
    )
  const live = open.find((o) => o.status === 'awaiting_payment' && Date.parse(o.expiresAt) > Date.now())
  // Paid (or the person says so): follow it on the confirmation screen until it's done.
  const tracking = open.find((o) => o.status !== 'awaiting_payment' || sent.includes(o.id))
  const celebrate = (
    <AnimatePresence>
      {landed && (
        <SuccessScreen
          verb="Added to your balance"
          big={`+${+landed.deliverUsdc} USDC`}
          sub={`₦${Number(landed.amountNgn).toLocaleString('en-NG', { maximumFractionDigits: 2 })} from your bank`}
          chip={{ label: 'From', name: 'Bought with naira', sub: 'through Linq', icon: <Landmark className="size-4" /> }}
          footer={`Klyro's fee: ${+landed.feeUsdc} USDC`}
          receiptHash={landed.deliveredTx ?? undefined}
          onDone={() => setLanded(null)}
        />
      )}
    </AnimatePresence>
  )
  return (
    <>
    {celebrate}
    <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
      {!verified ? <Verify address={address} onDone={() => setVerified(true)} /> : tracking ? <Confirming order={tracking} onBack={() => (localStorage.setItem(SENT, JSON.stringify(sentIds().filter((x) => x !== tracking.id))), setSent(sentIds()))} /> : live ? <PayIn order={live} onSent={() => (markSent(live.id), setSent(sentIds()))} /> : <Amount address={address} opts={opts} onOrder={refresh} onRetry={loadOpts} />}
      <Panel label="Recent purchases">
        <div className="space-y-2 p-5 text-sm">
          {!orders ? (
            <Skeleton className="h-14 w-full" />
          ) : orders.length === 0 ? (
            <p className="text-dim">No purchases yet. Your first one shows up here with its status.</p>
          ) : (
            orders.slice(0, 8).map((o) => (
              <div key={o.id} className="rounded-xl border border-line px-4 py-3">
                <p className="font-medium">
                  {o.deliverUsdc} USDC for {naira(o.amountNgn)}
                </p>
                <p className="flex items-center gap-2 text-xs text-dim">
                  <Dot tone={o.status === 'delivered' || o.status === 'refunded' ? 'acid' : o.status === 'failed' ? 'bad' : o.status === 'expired' ? 'dim' : 'warn'} />
                  {LABEL[o.status]}
                </p>
                {o.error && <p className="text-xs text-bad">{o.error}</p>}
              </div>
            ))
          )}
        </div>
      </Panel>
    </div>
    </>
  )
}

function Verify({ address, onDone }: { address: string; onDone: () => void }) {
  return (
    <Panel label="Verify your identity once" aside={<BadgeCheck className="size-3.5 text-dim" />}>
      <VerifyForm address={address} onDone={onDone} className="p-5" />
    </Panel>
  )
}

/** 0801 234 5678, +234 801 234 5678 and 2348012345678 all become 08012345678. */
export const normalPhone = (v: string) => {
  const d = v.replace(/[^\d+]/g, '').replace(/^\+/, '')
  return d.startsWith('234') && d.length === 13 ? `0${d.slice(3)}` : d
}

/**
 * The one-time NIN check naira payments need: name, date of birth, email, phone and NIN, checked by
 * Linq, and a bank account in your own name whose holder's name is checked against the name given.
 */
export function VerifyForm({ address, onDone, className }: { address: string; onDone: () => void; className?: string }) {
  const [f, setF] = useState({ firstName: '', lastName: '', birthDate: '', email: '', phone: '', nin: '', bankCode: '', accountNumber: '' })
  const [banks, setBanks] = useState<{ name: string; code: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  useEffect(() => {
    cashout.options().then((o) => setBanks(o.banks), () => setBanks([]))
  }, [])
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: k === 'nin' ? e.target.value.replace(/\D/g, '').slice(0, 11) : k === 'accountNumber' ? e.target.value.replace(/\D/g, '').slice(0, 10) : e.target.value })
  const phone = normalPhone(f.phone)
  // The youngest allowed birth date: 18 today.
  const adultMax = (() => {
    const d = new Date()
    return `${d.getFullYear() - 18}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const errors = {
    firstName: f.firstName.trim() ? null : 'Enter your first name as it is on your NIN.',
    lastName: f.lastName.trim() ? null : 'Enter your surname as it is on your NIN.',
    birthDate: !f.birthDate ? 'Enter your date of birth.' : f.birthDate <= adultMax ? null : 'You must be 18 or older.',
    email: /^\S+@\S+\.\S+$/.test(f.email.trim()) ? null : 'Enter a valid email address.',
    phone: /^0[789][01]\d{8}$/.test(phone) ? null : 'Enter a Nigerian mobile number, e.g. 0801 234 5678.',
    nin: f.nin.length === 11 ? null : `A NIN is 11 digits${f.nin ? ` (you have ${f.nin.length})` : ''}.`,
    bankCode: f.bankCode ? null : 'Choose your bank.',
    accountNumber: f.accountNumber.length === 10 ? null : 'Account numbers are 10 digits.',
  }
  const ready = Object.values(errors).every((e) => !e)
  const err = (k: keyof typeof errors) => (tried && errors[k] ? <span className="text-bad">{errors[k]}</span> : undefined)
  const go = async () => {
    if (!ready) return setTried(true)
    setBusy(true)
    try {
      const r = await onramp.verify(address, { firstName: f.firstName.trim(), lastName: f.lastName.trim(), email: f.email.trim(), phone, nin: f.nin, birthDate: f.birthDate, bankCode: f.bankCode, accountNumber: f.accountNumber })
      if (!r.nameMatches) toast.error('Names do not match', `Your bank says ${r.bankAccountName}, which does not match the name on your NIN. Your NIN is verified and your details will be reviewed.`)
      else toast.success('NIN verified', 'You can buy with naira now.')
      onDone()
    } catch (e) {
      toast.error('Could not verify', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={cx('space-y-3', className)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First name on your NIN" value={f.firstName} onChange={set('firstName')} autoComplete="given-name" hint={err('firstName')} />
        <Field label="Surname on your NIN" value={f.lastName} onChange={set('lastName')} autoComplete="family-name" hint={err('lastName')} />
      </div>
      <DatePicker label="Date of birth" value={f.birthDate} onChange={(birthDate) => setF((x) => ({ ...x, birthDate }))} max={adultMax} placeholder="Choose your date of birth" hint={err('birthDate')} />
      <Field label="NIN" inputMode="numeric" value={f.nin} onChange={set('nin')} hint={err('nin')} />
      <Select label="Your bank" placeholder="Choose a bank" searchable value={f.bankCode} onChange={(bankCode) => setF((x) => ({ ...x, bankCode }))} options={banks.map((b) => ({ value: b.code, label: b.name }))} hint={err('bankCode')} />
      <Field label="Account number" inputMode="numeric" value={f.accountNumber} onChange={set('accountNumber')} hint={err('accountNumber') ?? 'In your own name: it must match the name on your NIN.'} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Email" type="email" value={f.email} onChange={set('email')} autoComplete="email" hint={err('email')} />
        <Field label="Phone" type="tel" inputMode="tel" placeholder="08012345678" value={f.phone} onChange={set('phone')} autoComplete="tel" hint={err('phone')} />
      </div>
      <Button variant="primary" className="w-full" disabled={busy} onClick={go}>
        {busy ? 'Verifying…' : 'Verify NIN'}
      </Button>
      <p className="text-xs text-dim">Nigerian rules require identity checks for naira payments. Your NIN goes to Linq, the licensed provider, to be checked against your name. Klyro never stores your NIN or date of birth, and keeps only the last four digits of your account number.</p>
    </div>
  )
}

function Amount({ address, opts, onOrder, onRetry }: { address: string; opts: { rate: number | null; feeBps: number; minNgn: number; maxNgn: number }; onOrder: () => void; onRetry: () => void }) {
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const ngn = Number(amount)
  const usdc = opts.rate && ngn > 0 ? Math.floor((ngn / opts.rate) * 100) / 100 : null
  const fee = usdc !== null ? (usdc * opts.feeBps) / 10_000 : null
  // Why the purchase can't go ahead yet, in words; null when it can.
  const why = !opts.rate
    ? "Getting today's naira rate…"
    : !(ngn > 0)
      ? 'Enter how much naira you want to pay.'
      : ngn < opts.minNgn
        ? `The smallest purchase is ${naira(opts.minNgn)}.`
        : ngn > opts.maxNgn
          ? `The largest purchase is ${naira(opts.maxNgn)}.`
          : null
  const go = async () => {
    if (why) {
      setTried(true)
      if (!opts.rate) onRetry()
      return
    }
    setBusy(true)
    try {
      const r = await onramp.create(address, ngn)
      toast.info('Bank details ready', `Transfer ${naira(r.order.amountNgn)} to ${r.order.payTo.bank} before it expires.`)
      onOrder()
    } catch (e) {
      toast.error('Cannot buy', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label="Buy USDC" aside={<ShoppingCart className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        <Field label="You pay" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="NGN" />
        <div className="flex flex-wrap gap-2">
          {[5_000, 20_000, 50_000, 100_000].filter((x) => x <= opts.maxNgn).map((x) => (
            <button key={x} onClick={() => setAmount(String(x))} className="rounded-full border border-line px-3 py-1 text-xs hover:border-line-strong">
              {naira(x)}
            </button>
          ))}
        </div>
        {usdc !== null && (
          <p className="text-sm">
            You get about <span className="font-semibold">{Math.max(0, usdc - (fee ?? 0)).toFixed(2)} USDC</span>
            <span className="text-dim">
              {' '}
              at {naira(opts.rate!)} per dollar, after Klyro's {opts.feeBps / 100}% fee. The bank may add a small transfer fee.
            </span>
          </p>
        )}
        {why && (tried || !opts.rate || (ngn > 0 && why !== 'Enter how much naira you want to pay.')) && <p className={cx('text-sm', opts.rate ? 'text-bad' : 'text-dim')}>{why}</p>}
        <Button variant="primary" className="w-full" disabled={busy} onClick={go}>
          {busy ? 'Getting bank details…' : 'Get bank details'}
        </Button>
      </div>
    </Panel>
  )
}

function PayIn({ order, onSent }: { order: OnrampOrder; onSent: () => void }) {
  return (
    <Panel label="Transfer naira to this account" aside={<Landmark className="size-3.5 text-dim" />}>
      <PayInDetails order={order} className="p-5" />
      <div className="px-5 pb-5">
        <Button variant="primary" className="h-12 w-full text-base" onClick={onSent}>
          I've sent {naira(order.amountNgn)}
        </Button>
      </div>
    </Panel>
  )
}

const STEPS: { label: string; done: OnrampOrder['status'][] }[] = [
  { label: 'You sent the transfer', done: ['awaiting_payment', 'processing', 'received', 'delivered'] },
  { label: 'Linq received your naira', done: ['processing', 'received', 'delivered'] },
  { label: 'USDC bought and on its way', done: ['received', 'delivered'] },
  { label: 'USDC in your Klyro account', done: ['delivered'] },
]

/** After "I've sent it": each step of the purchase, updated as the order moves. */
function Confirming({ order, onBack }: { order: OnrampOrder; onBack: () => void }) {
  const bad = ['failed', 'expired', 'refunding', 'refunded'].includes(order.status)
  const current = STEPS.findIndex((s) => !s.done.includes(order.status))
  return (
    <Panel label="Confirming your payment" aside={<Landmark className="size-3.5 text-dim" />}>
      <div className="space-y-5 p-5">
        <div>
          <p className="font-display text-3xl font-semibold tabular-nums">{naira(order.amountNgn)}</p>
          <p className="mt-1 text-sm text-dim">
            For {order.deliverUsdc} USDC · {LABEL[order.status]}
          </p>
        </div>
        {bad ? (
          <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
            {order.status === 'expired'
              ? 'No transfer for this order arrived in time. If you did send money, Linq refunds it to your bank.'
              : order.status === 'failed'
                ? `This purchase failed${order.error ? `: ${order.error}` : ''}. If your naira arrived, Linq refunds it to your bank.`
                : LABEL[order.status] + '. It goes back to the account you paid from.'}
          </p>
        ) : (
          <ol className="space-y-3">
            {STEPS.map((s, i) => {
              const done = s.done.includes(order.status)
              const now = i === current
              return (
                <li key={s.label} className="flex items-center gap-3 text-sm">
                  <span className={cx('grid size-6 shrink-0 place-items-center rounded-full', done ? 'bg-mint/20 text-mint' : now ? 'bg-acid/20 text-acid-ink' : 'bg-raise text-faint')}>
                    {done ? <Check className="size-3.5" /> : now ? <Loader2 className="size-3.5 animate-spin" /> : <span className="size-1.5 rounded-full bg-current" />}
                  </span>
                  <span className={cx(done ? 'text-fg' : now ? 'font-medium text-fg' : 'text-dim')}>{s.label}</span>
                </li>
              )
            })}
          </ol>
        )}
        <p className="text-xs text-dim">Bank transfers usually show up within a few minutes. This screen updates by itself; you can leave it and come back.</p>
        {order.status === 'awaiting_payment' && (
          <Button variant="quiet" className="w-full" onClick={onBack}>
            I haven't sent it yet: show the bank details
          </Button>
        )}
      </div>
    </Panel>
  )
}

/** The bank account, exact amount and countdown for a naira purchase waiting for its transfer. */
export function PayInDetails({ order, className }: { order: OnrampOrder; className?: string }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const left = Math.max(0, Math.floor((Date.parse(order.expiresAt) - now) / 1000))
  return (
      <div className={cx('space-y-4', className)}>
        <div className="rounded-2xl bg-raise p-5">
          <p className="micro">Amount, exactly</p>
          <CopyText value={String(Number(order.amountNgn))} display={naira(order.amountNgn)} className="font-display text-4xl font-semibold tabular-nums" />
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-dim">Bank</dt>
              <dd className="font-medium">{order.payTo.bank}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-dim">Account number</dt>
              <dd>
                <CopyText value={order.payTo.accountNumber} className="font-mono font-medium" />
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-dim">Account name</dt>
              <dd className="font-medium">{order.payTo.accountName}</dd>
            </div>
          </dl>
        </div>
        <p className="flex items-center gap-2 text-sm">
          <Dot tone="warn" /> Waiting for your transfer · {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left
        </p>
        <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
          Send exactly {naira(order.amountNgn)}, in one transfer. A different amount can't be matched to this order: it may be refunded or held up.
        </p>
        <p className="text-xs text-dim">
          Send it from your bank app. When it arrives, {order.deliverUsdc} USDC goes to your Klyro account; this page updates by itself. If the purchase can't complete, Linq refunds your naira.
        </p>
      </div>
  )
}
