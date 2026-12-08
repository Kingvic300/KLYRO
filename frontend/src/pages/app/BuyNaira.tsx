import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { SuccessScreen } from '../../components/SuccessScreen'
import { BadgeCheck, Check, Landmark, Loader2, ShoppingCart } from 'lucide-react'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { Button, CopyText, Dot, Field, PageHead, Panel, Skeleton, SkeletonPanel, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { cashout, onramp, type OnrampAsset, type OnrampOrder } from '../../lib/stellar'
import { DatePicker } from '../../components/DatePicker'
import { Select } from '../../components/Select'

const LABELS = (a: OnrampAsset): Record<OnrampOrder['status'], string> => ({
  awaiting_payment: 'Waiting for your bank transfer',
  processing: `Naira received, buying ${a}`,
  received: `${a} on its way to your account`,
  delivered: `${a} in your account`,
  failed: 'Failed',
  expired: 'Expired: no transfer arrived in time',
  refunding: 'Refunding your naira',
  refunded: 'Naira refunded',
})
const label = (o: OnrampOrder) => LABELS(o.asset ?? 'USDC')[o.status]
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
      <PageHead title="Buy">Pay naira by bank transfer and get USDC in your Klyro account. Add your details once, then every purchase is one transfer from your own bank account.</PageHead>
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
  const loadOpts = () => onramp.options().then(setOpts, () => setOpts({ enabled: false, reason: 'The Klyro server is not reachable.', rate: null, xlmRate: null, feeBps: 0, minNgn: 0, maxNgn: 0 }))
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
          big={`+${+landed.deliverUsdc} ${landed.asset ?? 'USDC'}`}
          sub={`₦${Number(landed.amountNgn).toLocaleString('en-NG', { maximumFractionDigits: 2 })} from your bank`}
          chip={{ label: 'From', name: 'Bought with naira', sub: 'through Paycrest', icon: <Landmark className="size-4" /> }}
          footer={`Klyro's fee: ${+landed.feeUsdc} ${landed.asset ?? 'USDC'}`}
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
                  {o.deliverUsdc} {o.asset ?? 'USDC'} for {naira(o.amountNgn)}
                </p>
                <p className="flex items-center gap-2 text-xs text-dim">
                  <Dot tone={o.status === 'delivered' || o.status === 'refunded' ? 'acid' : o.status === 'failed' ? 'bad' : o.status === 'expired' ? 'dim' : 'warn'} />
                  {label(o)}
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
 * The one-time details naira payments need (Paycrest's identity check): date of birth, BVN or NIN,
 * and a bank account in your own name for refunds. Your legal name is the one your bank holds.
 */
export function VerifyForm({ address, onDone, className }: { address: string; onDone: () => void; className?: string }) {
  const [f, setF] = useState({ birthDate: '', idType: 'BVN' as 'BVN' | 'NIN', idNumber: '', idName: '', bankCode: '', accountNumber: '', email: '', phone: '' })
  const [banks, setBanks] = useState<{ name: string; code: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  useEffect(() => {
    cashout.options().then((o) => setBanks(o.banks), () => setBanks([]))
  }, [])
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: k === 'idNumber' ? e.target.value.replace(/\D/g, '').slice(0, 11) : k === 'accountNumber' ? e.target.value.replace(/\D/g, '').slice(0, 10) : e.target.value })
  const phone = normalPhone(f.phone)
  // The youngest allowed birth date: 18 today.
  const adultMax = (() => {
    const d = new Date()
    return `${d.getFullYear() - 18}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const errors = {
    birthDate: !f.birthDate ? 'Enter your date of birth.' : f.birthDate <= adultMax ? null : 'You must be 18 or older.',
    idName: f.idName.trim().split(/\s+/).length >= 2 ? null : `Enter your full name as it is on your ${f.idType}: first name and surname.`,
    idNumber: f.idNumber.length === 11 ? null : `A ${f.idType} is 11 digits${f.idNumber ? ` (you have ${f.idNumber.length})` : ''}.`,
    bankCode: f.bankCode ? null : 'Choose your bank.',
    accountNumber: f.accountNumber.length === 10 ? null : 'Account numbers are 10 digits.',
    email: !f.email.trim() || /^\S+@\S+\.\S+$/.test(f.email.trim()) ? null : 'Enter a valid email address.',
    phone: !f.phone.trim() || /^0[789][01]\d{8}$/.test(phone) ? null : 'Enter a Nigerian mobile number, e.g. 0801 234 5678.',
  }
  const ready = Object.values(errors).every((e) => !e)
  const err = (k: keyof typeof errors) => (tried && errors[k] ? <span className="text-bad">{errors[k]}</span> : undefined)
  const go = async () => {
    if (!ready) return setTried(true)
    setBusy(true)
    try {
      const r = await onramp.verify(address, { birthDate: f.birthDate, idType: f.idType, idNumber: f.idNumber, idName: f.idName.trim(), bankCode: f.bankCode, accountNumber: f.accountNumber, ...(f.email.trim() ? { email: f.email.trim() } : {}), ...(f.phone.trim() ? { phone } : {}) })
      if (r.customer?.nameMatches === false) toast.error('Names do not match', `Your bank says ${r.customer.fullName}, which does not match the name on your ${f.idType}. Your details are saved and will be reviewed.`)
      else toast.success('Details saved', r.customer ? `Buying as ${r.customer.fullName}.` : 'You can buy with naira now.')
      onDone()
    } catch (e) {
      toast.error('Could not save your details', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={cx('space-y-3', className)}>
      <Field label={`Full name on your ${f.idType}`} value={f.idName} onChange={set('idName')} autoComplete="name" placeholder="As it is on your ID" hint={err('idName') ?? 'It must match the name on your bank account below.'} />
      <DatePicker label="Date of birth" value={f.birthDate} onChange={(birthDate) => setF((x) => ({ ...x, birthDate }))} max={adultMax} placeholder="Choose your date of birth" hint={err('birthDate')} />
      <div className="grid gap-3 sm:grid-cols-[auto_1fr]">
        <Select label="ID" className="sm:w-28" value={f.idType} onChange={(idType) => setF((x) => ({ ...x, idType }))} options={[{ value: 'BVN', label: 'BVN' }, { value: 'NIN', label: 'NIN' }]} />
        <Field label={`${f.idType} number`} inputMode="numeric" value={f.idNumber} onChange={set('idNumber')} hint={err('idNumber')} />
      </div>
      <Select label="Your bank, for refunds" placeholder="Choose a bank" value={f.bankCode} onChange={(bankCode) => setF((x) => ({ ...x, bankCode }))} options={banks.map((b) => ({ value: b.code, label: b.name }))} hint={err('bankCode')} />
      <Field label="Account number" inputMode="numeric" value={f.accountNumber} onChange={set('accountNumber')} hint={err('accountNumber') ?? 'In your own name. Pay for purchases from this account.'} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Email (optional)" type="email" value={f.email} onChange={set('email')} autoComplete="email" hint={err('email')} />
        <Field label="Phone (optional)" type="tel" inputMode="tel" placeholder="08012345678" value={f.phone} onChange={set('phone')} autoComplete="tel" hint={err('phone')} />
      </div>
      <Button variant="primary" className="w-full" disabled={busy} onClick={go}>
        {busy ? 'Checking with your bank…' : 'Save details'}
      </Button>
      <p className="text-xs text-dim">
        Nigerian rules require identity checks for naira payments. Your details go to Paycrest, the payment provider, with each purchase. Klyro keeps your {f.idType} and account number encrypted, and shows only their last four digits. Naira paid from an account in someone else's name is sent back.
      </p>
    </div>
  )
}

function Amount({ address, opts, onOrder, onRetry }: { address: string; opts: { rate: number | null; xlmRate: number | null; feeBps: number; minNgn: number; maxNgn: number }; onOrder: () => void; onRetry: () => void }) {
  const [amount, setAmount] = useState('')
  const [asset, setAsset] = useState<OnrampAsset>('USDC')
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const ngn = Number(amount)
  // Naira per one unit of what is being bought.
  const rate = asset === 'XLM' ? opts.xlmRate : opts.rate
  const got = rate && ngn > 0 ? Math.floor((ngn / rate) * 100) / 100 : null
  const fee = got !== null ? (got * opts.feeBps) / 10_000 : null
  // Why the purchase can't go ahead yet, in words; null when it can.
  const why = !rate
    ? asset === 'XLM' && opts.rate
      ? "The XLM price isn't available right now. Try again in a minute, or buy USDC."
      : "Getting today's naira rate…"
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
      if (!rate) onRetry()
      return
    }
    setBusy(true)
    try {
      const r = await onramp.create(address, ngn, asset)
      toast.info('Bank details ready', `Transfer ${naira(r.order.amountNgn)} to ${r.order.payTo.bank} before it expires.`)
      onOrder()
    } catch (e) {
      toast.error('Cannot buy', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label={`Buy ${asset}`} aside={<ShoppingCart className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        {opts.xlmRate !== null && (
        <div role="radiogroup" aria-label="What to buy" className="grid grid-cols-2 gap-1 rounded-xl bg-raise p-1">
          {(['USDC', 'XLM'] as const).map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={asset === a}
              onClick={() => setAsset(a)}
              className={cx('rounded-lg px-3 py-2 text-left transition-colors', asset === a ? 'bg-panel shadow-sm' : 'text-dim hover:text-fg')}
            >
              <span className="block text-sm font-semibold">{a}</span>
              <span className="block text-xs text-dim">{a === 'USDC' ? 'Dollars, steady value' : 'Stellar lumens, price moves'}</span>
            </button>
          ))}
        </div>
        )}
        <Field label="You pay" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="NGN" />
        <div className="flex flex-wrap gap-2">
          {[5_000, 20_000, 50_000, 100_000].filter((x) => x <= opts.maxNgn).map((x) => (
            <button key={x} onClick={() => setAmount(String(x))} className="rounded-full border border-line px-3 py-1 text-xs hover:border-line-strong">
              {naira(x)}
            </button>
          ))}
        </div>
        {got !== null && (
          <p className="text-sm">
            You get about <span className="font-semibold">{Math.max(0, got - (fee ?? 0)).toFixed(2)} {asset}</span>
            <span className="text-dim">
              {' '}
              at {naira(rate!)} per {asset === 'XLM' ? 'XLM' : 'dollar'}, after Klyro's {opts.feeBps / 100}% fee. {asset === 'XLM' ? "XLM's price is locked when you get the bank details." : ''} The bank may add a small transfer fee.
            </span>
          </p>
        )}
        {why && (tried || !rate || (ngn > 0 && why !== 'Enter how much naira you want to pay.')) && <p className={cx('text-sm', rate ? 'text-bad' : 'text-dim')}>{why}</p>}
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

const steps = (a: OnrampAsset): { label: string; done: OnrampOrder['status'][] }[] => [
  { label: 'You sent the transfer', done: ['awaiting_payment', 'processing', 'received', 'delivered'] },
  { label: 'Paycrest received your naira', done: ['processing', 'received', 'delivered'] },
  { label: `${a} bought and on its way`, done: ['received', 'delivered'] },
  { label: `${a} in your Klyro account`, done: ['delivered'] },
]

/** After "I've sent it": each step of the purchase, updated as the order moves. */
function Confirming({ order, onBack }: { order: OnrampOrder; onBack: () => void }) {
  const bad = ['failed', 'expired', 'refunding', 'refunded'].includes(order.status)
  const STEPS = steps(order.asset ?? 'USDC')
  const current = STEPS.findIndex((s) => !s.done.includes(order.status))
  return (
    <Panel label="Confirming your payment" aside={<Landmark className="size-3.5 text-dim" />}>
      <div className="space-y-5 p-5">
        <div>
          <p className="font-display text-3xl font-semibold tabular-nums">{naira(order.amountNgn)}</p>
          <p className="mt-1 text-sm text-dim">
            For {order.deliverUsdc} {order.asset ?? 'USDC'} · {label(order)}
          </p>
        </div>
        {bad ? (
          <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
            {order.status === 'expired'
              ? 'No transfer for this order arrived in time. If you did send money, Paycrest refunds it to your bank.'
              : order.status === 'failed'
                ? `This purchase failed${order.error ? `: ${order.error}` : ''}. If your naira arrived, Paycrest refunds it to your bank.`
                : label(order) + '. It goes back to the account you paid from.'}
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
          Send it from your bank app. When it arrives, {order.deliverUsdc} {order.asset ?? 'USDC'} goes to your Klyro account; this page updates by itself. If the purchase can't complete, your naira goes back to your bank account.
        </p>
      </div>
  )
}
