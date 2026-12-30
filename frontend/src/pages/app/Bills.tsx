/** Pay airtime, data, electricity and TV with USDC. */
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { BadgeCheck, Bookmark, Check, CheckCircle2, Clock, Phone, Plug, RotateCcw, ShieldCheck, Tv, Wifi, X } from 'lucide-react'
import { reviewStellarLater } from '../../components/StellarReview'
import { SignInPrompt, StellarGate, usePrivate, useStellarState } from '../../components/StellarGate'
import { Button, CopyText, Dot, Empty, PageHead, Panel, Skeleton, ago, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { setState, uid, useStore, type Biller } from '../../lib/store'
import { bills, ensureSignedIn, onramp, phones, type BillOrder, type BillProduct } from '../../lib/stellar'
import { Spin } from '../../components/Spin'
import { isMobile, mobile, networkOf, recentNumbers } from '../../lib/airtime'

const CATS = [
  { id: 'airtime', label: 'Airtime', icon: Phone },
  { id: 'data', label: 'Data', icon: Wifi },
  { id: 'electricity', label: 'Electricity', icon: Plug },
  { id: 'tv', label: 'TV', icon: Tv },
] as const

/** Brand colours, so each provider is recognisable at a glance. */
const BRAND: Record<string, string> = {
  MTN: 'bg-[#ffcc00] text-black',
  Airtel: 'bg-[#e40000] text-white',
  Glo: 'bg-[#50b848] text-white',
  '9mobile': 'bg-[#006e53] text-white',
  DStv: 'bg-[#0a7cc1] text-white',
  GOtv: 'bg-[#6cbe45] text-white',
}
const QUICK: Record<string, number[]> = { airtime: [100, 200, 500, 1000, 2000, 5000], electricity: [1000, 2000, 5000, 10000, 20000] }
const naira = (n: number) => `₦${n.toLocaleString()}`
/** "+2348031234567" → "08031234567". */
const local = (p: string) => (p.startsWith('+234') ? `0${p.slice(4)}` : p)
const short = (name: string) => name.replace(/\s*\(.*\)$/, '').replace(/ Electric$/, '')
const PHONE_CATS = ['airtime', 'data']
const ordinal = (n: number) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`

function ProviderMark({ name, className }: { name: string; className?: string }) {
  return <span className={cx('grid size-9 shrink-0 place-items-center rounded-full font-display text-xs font-bold', BRAND[name] ?? 'bg-fg text-ink', className)}>{name.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase()}</span>
}

const statusTone = { delivered: 'acid', paid: 'warn', awaiting_payment: 'dim', failed: 'bad', refunded: 'dim', expired: 'dim', cancelled: 'dim' } as const
const statusLabel = { delivered: 'Delivered', paid: 'Processing', awaiting_payment: 'Not paid', failed: 'Failed', refunded: 'Refunded', expired: 'Not paid', cancelled: 'Cancelled' } as const

export default function Bills() {
  return (
    <>
      <PageHead title="Airtime, data and bills">Pay Nigerian airtime, data, electricity and TV with USDC from your Klyro wallet. If the provider can't deliver, your USDC comes straight back.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const address = useStore((s) => s.stellar!.address)
  const { state, reload: reloadBalance } = useStellarState()
  const [cat, setCat] = useState<BillProduct['category']>('airtime')
  const [items, setItems] = useState<BillProduct[]>([])
  const [rate, setRate] = useState(0)
  const [provider, setProvider] = useState('')
  const [needsCustomer, setNeedsCustomer] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [off, setOff] = useState('')
  // Linq bills need the NIN check from Buy with naira, once.
  const verified = usePrivate((a) => (needsCustomer ? onramp.customer(a).then((r) => !!r.customer?.verified) : Promise.resolve(true)), [needsCustomer])
  const [productId, setProductId] = useState('')
  const [pick, setPick] = useState('')
  const [manual, setManual] = useState(false)
  const mine = usePrivate((a) => phones.mine(a).catch(() => null))
  const myPhone = mine.data?.phone ? local(mine.data.phone) : ''
  const [customer, setCustomer] = useState('')
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const billers = useStore((s) => s.billers)
  const [today] = useState(() => new Date().getDate())
  const [save, setSave] = useState(false)
  const [saveAs, setSaveAs] = useState('')
  const [remind, setRemind] = useState(false)
  // A saved biller to fill in once its category's catalog has loaded (from a chip or ?biller=).
  const want = useRef<Biller | null>(null)
  const [params, setParams] = useSearchParams()
  const openBiller = (b: Biller) => {
    want.current = b
    if (b.category === cat && items.length) applyBiller(b)
    else setCat(b.category)
  }
  const applyBiller = (b: Biller) => {
    want.current = null
    setPick(b.provider)
    setManual(true)
    setProductId(b.productId)
    setCustomer(b.customerId)
    setAmount(String(b.amountNgn))
    setName('')
    setSave(false)
  }
  useEffect(() => {
    const id = params.get('biller')
    const b = id && billers.find((x) => x.id === id)
    if (b) {
      openBiller(b)
      setParams({}, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params])
  const history = usePrivate((a) => bills.list(a))
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)

  useEffect(() => {
    setLoaded(false)
    bills.catalog(cat).then(
      (r) => {
        setItems(r.items)
        setRate(r.ngnPerUsd)
        setProvider(r.provider)
        setNeedsCustomer(!!r.needsCustomer)
        setProductId(r.items[0]?.id ?? '')
        setPick(r.items[0]?.provider ?? '')
        setManual(false)
        setOff('')
        setLoaded(true)
        if (want.current?.category === cat) {
          const b = want.current
          want.current = null
          if (r.items.some((x) => x.id === b.productId)) {
            setPick(b.provider)
            setManual(true)
            setProductId(b.productId)
            setCustomer(b.customerId)
            setAmount(String(b.amountNgn))
          } else toast.error('Not available', `${b.productName} is not on sale right now.`)
        }
      },
      (e: Error) => (setOff(e.message), setItems([]), setLoaded(true)),
    )
    setName('')
  }, [cat])

  // While a bill is with the provider, check back until it's delivered or refunded.
  const processing = history.data?.items.some((o) => o.status === 'paid')
  useEffect(() => {
    if (!processing) return
    const t = setInterval(() => history.reload(), 5_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processing])

  const providers = [...new Set(items.map((p) => p.provider))]
  const plans = items.filter((p) => p.provider === pick)
  const fixed = plans.some((p) => p.amountNgn)
  const product = fixed ? plans.find((p) => p.id === productId) : plans[0]
  const byPhone = cat === 'airtime' || cat === 'data'
  const choose = (prov: string) => {
    setPick(prov)
    setProductId(items.find((p) => p.provider === prov)?.id ?? '')
    setName('')
  }
  const typeCustomer = (v: string) => {
    const d = byPhone ? mobile(v) : v.replace(/\D/g, '').slice(0, 13)
    setCustomer(d)
    setName('')
    // Follow the number's network until the person picks one themselves.
    const net = byPhone ? networkOf(d) : undefined
    if (net && !manual && providers.includes(net)) choose(net)
  }
  const again = (o: BillOrder) => {
    const p = items.find((x) => x.name === o.product)
    if (!p) return toast.error('Not available', `${o.product} is not on sale right now.`)
    choose(p.provider)
    setProductId(p.id)
    setCustomer(o.customerId)
    if (!p.amountNgn) setAmount(String(o.amountNgn))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const ngn = product?.amountNgn ?? Number(amount)
  const usdc = ngn && rate ? (Math.ceil((ngn / rate) * 100) / 100).toFixed(2) : ''
  const customerLabel = product?.customer === 'meter' ? 'Meter number' : product?.customer === 'smartcard' ? 'Smartcard or IUC number' : 'Phone number'

  const needsName = product && product.customer !== 'phone'
  const min = provider === 'linq' ? 100 : 50
  const max = provider === 'linq' ? 50_000 : 500_000
  const badNumber = byPhone && !isMobile(customer)
  // Shown before the review, so nobody gets as far as their fingerprint to learn it.
  const held = state ? Number(state.balances.USDC ?? 0) : null
  const lacking = !!usdc && held !== null && Number(usdc) > held
  const issuedBy = byPhone ? networkOf(customer) : undefined
  const recent = byPhone ? recentNumbers(history.data?.items ?? [], [...billers.map((b) => b.customerId), ...(myPhone ? [myPhone] : [])]) : []
  const why = !product
    ? 'Pick what to pay for.'
    : badNumber || customer.length < 6
      ? byPhone
        ? 'Enter an 11-digit Nigerian mobile number, like 0803 123 4567.'
        : `Enter the ${customerLabel.toLowerCase()}.`
      : needsName && !name
        ? `Checking the ${customerLabel.toLowerCase()}…`
        : !(ngn >= min)
          ? `The smallest payment is ₦${min}.`
          : ngn > max
            ? `The most in one go is ${naira(max)}.`
            : !rate
              ? "Getting today's naira rate…"
              : lacking
                ? `You have ${held!.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC, and this needs ${usdc}.`
                : null

  async function buy() {
    if (!product) return
    setBusy(true)
    try {
      await ensureSignedIn()
      // The review opens at once and fills in when the order is ready.
      const sent = await reviewStellarLater(async () => {
        const o = await bills.order(address, { productId: product.id, customerId: customer.trim(), amountNgn: product.amountNgn ? undefined : ngn })
        return { action: { type: 'transfer', asset: 'USDC', to: o.to, amount: o.amountUsdc }, requestId: o.requestId }
      })
      if (sent) {
        await history.reload()
        reloadBalance()
        toast.success('Bill paid', provider === 'linq' ? 'Your airtime usually arrives within a minute.' : product.category === 'electricity' ? 'Your token is below. If your number is linked in Settings, it is texted to you too.' : 'Delivered.')
        const now = Date.now()
        const known = billers.find((b) => b.productId === product.id && b.customerId === customer.trim())
        if (known) setState((st) => ({ ...st, billers: st.billers.map((b) => (b.id === known.id ? { ...b, lastPaidAt: now, amountNgn: ngn } : b)) }))
        else if (save) {
          const b: Biller = {
            id: uid(),
            label: saveAs.trim() || `${short(product.provider)} ${customer.trim().slice(-4)}`,
            category: product.category,
            productId: product.id,
            productName: product.name,
            provider: product.provider,
            customerId: customer.trim(),
            amountNgn: ngn,
            remindDay: remind ? new Date().getDate() : null,
            lastPaidAt: now,
          }
          setState((st) => ({ ...st, billers: [b, ...st.billers].slice(0, 12) }))
          setSave(false)
          setSaveAs('')
        }
        setCustomer('')
        setAmount('')
        setName('')
      }
    } catch (e) {
      toast.error('Not paid', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel>
        <div className="space-y-4 p-5">
          <div role="tablist" className="grid grid-cols-4 gap-1 rounded-full bg-raise p-1">
            {CATS.map((c) => (
              <button
                key={c.id}
                role="tab"
                aria-label={c.label}
                aria-selected={cat === c.id}
                onClick={() => {
                  // A phone number carries over between airtime and data, not into a meter or smartcard field.
                  if (PHONE_CATS.includes(c.id) !== PHONE_CATS.includes(cat)) setCustomer('')
                  setAmount('')
                  setCat(c.id)
                }}
                className={cx('relative flex h-10 items-center justify-center gap-1.5 rounded-full text-sm font-medium transition-colors', cat === c.id ? 'text-fg' : 'text-dim hover:text-fg')}
              >
                {cat === c.id && <motion.span layoutId="bill-cat" className="absolute inset-0 rounded-full bg-panel shadow-[var(--k-shadow)]" transition={{ type: 'spring', stiffness: 460, damping: 36 }} />}
                <c.icon className="relative size-4" />
                <span className="relative hidden sm:inline">{c.label}</span>
              </button>
            ))}
          </div>
          {billers.length > 0 && (
            <div>
              <p className="micro mb-1.5">Saved</p>
              <div className="flex flex-wrap gap-2 pb-1">
                {billers.map((b) => (
                  <span key={b.id} className="group flex shrink-0 items-center rounded-full border border-line bg-panel pr-1 transition-colors hover:border-acid-ink">
                    <button onClick={() => openBiller(b)} className="flex items-center gap-2 py-1 pr-1 pl-1">
                      <ProviderMark name={b.provider} className="size-7 text-xs" />
                      <span className="text-left leading-tight">
                        <span className="block text-sm font-medium">{b.label}</span>
                        <span className="block text-xs text-dim">{naira(b.amountNgn)}</span>
                      </span>
                    </button>
                    <button onClick={() => (setState((st) => ({ ...st, billers: st.billers.filter((x) => x.id !== b.id) })), toast.undo(`${b.label} removed`, () => setState((st) => ({ ...st, billers: [b, ...st.billers.filter((x) => x.id !== b.id)] }))))} className="grid size-6 place-items-center rounded-full text-faint hover:text-bad" aria-label={`Remove ${b.label}`}>
                      <X className="size-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
          {!loaded ? (
            <div className="space-y-3">
              <Skeleton className="h-16" />
              <Skeleton className="h-14" />
            </div>
          ) : off ? (
            /not enabled/i.test(off) ? (
              <div className="flex flex-col items-start gap-2 rounded-xl bg-raise px-4 py-4">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-panel px-2.5 py-0.5 text-xs font-medium text-dim">
                  <Clock className="size-3.5" /> Coming soon
                </span>
                <p className="text-sm text-dim">Airtime, data, electricity and TV, paid straight from your Klyro balance. We're switching this on soon.</p>
              </div>
            ) : (
              <p className="rounded-xl bg-raise px-4 py-3 text-sm text-dim">{off}</p>
            )
          ) : items.length === 0 ? (
            cat === 'airtime' ? (
              <p className="rounded-xl bg-raise px-4 py-4 text-sm text-dim">No airtime plans could be loaded just now. Try again in a moment.</p>
            ) : (
              <div className="space-y-2 rounded-xl bg-raise px-4 py-4">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-panel px-2.5 py-1 text-xs text-dim"><Clock className="size-3.5" /> Coming soon</span>
                <p className="text-sm text-dim">{CATS.find((c) => c.id === cat)?.label} payments are coming soon.</p>
              </div>
            )
          ) : needsCustomer && verified.data === false ? (
            <div className="space-y-3 rounded-xl bg-raise px-4 py-4">
              <p className="flex items-center gap-2 text-sm font-medium"><ShieldCheck className="size-4" /> Verify your NIN once</p>
              <p className="text-sm text-dim">Our payment partner needs to know who you are before paying bills. It's the same check as buying with naira, and you only do it once.</p>
              <Link to="/app/buy" className="inline-flex h-10 items-center rounded-full bg-fg px-4 text-sm font-medium text-ink">Verify now</Link>
            </div>
          ) : (
          <>
          {/* 1. Who it's for. For airtime and data the number comes first and picks the network. */}
          {byPhone && (
            <div>
              <label htmlFor="bill-customer" className="micro mb-1.5 block">{customerLabel}</label>
              <div className="flex items-center rounded-2xl border border-line-strong bg-ink pr-1.5 focus-within:border-acid-ink">
                <Phone className="ml-3.5 size-4 shrink-0 text-faint" />
                <input id="bill-customer" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={customer} onChange={(e) => typeCustomer(e.target.value)} className="h-12 w-full min-w-0 bg-transparent px-3 font-mono text-base tracking-wide focus:outline-none" />
                {myPhone && customer !== myPhone && (
                  <button onClick={() => typeCustomer(myPhone)} className="h-8 shrink-0 rounded-full bg-raise px-3 text-xs font-medium text-dim hover:text-fg">
                    My number
                  </button>
                )}
              </div>
              {recent.length > 0 && !isMobile(customer) && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-dim">Recent</span>
                  {recent.map((r) => (
                    <button
                      key={r.number}
                      type="button"
                      onClick={() => {
                        setCustomer(r.number)
                        // The network that delivered last time, even where the number was moved from another.
                        if (providers.includes(r.provider)) (choose(r.provider), setManual(networkOf(r.number) !== r.provider))
                      }}
                      className="flex h-9 items-center gap-1.5 rounded-full border border-line pr-3 pl-1 font-mono text-xs hover:border-line-strong"
                    >
                      <ProviderMark name={r.provider} className="size-7 text-[10px]" /> {r.number}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 2. Network, company or provider. */}
          <div>
            <p className="micro mb-1.5">{byPhone ? 'Network' : cat === 'electricity' ? 'Electricity company' : 'Provider'}</p>
            <div className={cx('grid gap-2', providers.length <= 4 ? 'grid-cols-4' : 'grid-cols-2 sm:grid-cols-3')}>
              {providers.map((prov) => {
                const on = prov === pick
                return (
                  <button
                    key={prov}
                    onClick={() => {
                      choose(prov)
                      setManual(true)
                    }}
                    aria-pressed={on}
                    className={cx(
                      'relative flex items-center gap-2 rounded-2xl border p-2 text-left text-sm transition-colors',
                      providers.length <= 4 && 'flex-col py-3 text-center',
                      on ? 'border-acid-ink bg-acid/10 font-semibold' : 'border-line text-dim hover:border-line-strong hover:text-fg',
                    )}
                  >
                    <ProviderMark name={prov} />
                    <span className="min-w-0 truncate">{short(prov)}</span>
                    {on && <Check className="absolute top-1.5 right-1.5 size-3.5 text-acid-ink" strokeWidth={3} />}
                  </button>
                )
              })}
            </div>
            {byPhone && manual && issuedBy && issuedBy !== pick && providers.includes(issuedBy) && (
              <p role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-warn">
                This looks like {/^[AM]/.test(issuedBy) ? 'an' : 'a'} {issuedBy} number. Keep {pick} only if it was moved to {pick}.
                <button type="button" onClick={() => (choose(issuedBy), setManual(false))} className="rounded-full border border-current px-2.5 py-1 font-medium">
                  Use {issuedBy}
                </button>
              </p>
            )}
            {byPhone && !manual && issuedBy === pick && <p className="mt-1.5 text-xs text-dim">Picked from the number. Tap another if they've ported.</p>}
          </div>

          {/* Meter and smartcard: the number after the company, checked against the provider. */}
          {!byPhone && (
            <div>
              <label htmlFor="bill-customer" className="micro mb-1.5 block">{customerLabel}</label>
              <div className="flex items-center rounded-2xl border border-line-strong bg-ink pr-1.5 focus-within:border-acid-ink">
                <input id="bill-customer" inputMode="numeric" value={customer} onChange={(e) => typeCustomer(e.target.value)} className="h-12 w-full min-w-0 bg-transparent px-3.5 font-mono text-base tracking-wide focus:outline-none" />
                {needsName && !name && (
                  <Button
                    disabled={customer.length < 6}
                    onClick={() =>
                      bills.verify(productId || product!.id, customer).then(
                        (r) => setName(r.name),
                        (e: Error) => toast.error('Not found', e.message),
                      )
                    }
                  >
                    Check
                  </Button>
                )}
              </div>
              {name && (
                <p className="mt-2 flex items-center gap-2 text-sm text-mint">
                  <BadgeCheck className="size-4" /> {name}
                </p>
              )}
            </div>
          )}

          {/* 3. Plan (fixed prices) or amount. */}
          {fixed ? (
            <div>
              <p className="micro mb-1.5">Plan</p>
              <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto pr-0.5 sm:grid-cols-3">
                {plans.map((p) => {
                  const on = p.id === productId
                  return (
                    <button key={p.id} onClick={() => setProductId(p.id)} aria-pressed={on} className={cx('rounded-2xl border p-3 text-left transition-colors', on ? 'border-acid-ink bg-acid/10' : 'border-line hover:border-line-strong')}>
                      <span className="block font-display text-lg font-semibold">{naira(p.amountNgn!)}</span>
                      <span className="line-clamp-2 text-xs text-dim">{p.name.replace(new RegExp(`^${p.provider}\\s*`), '')}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            <div>
              <label htmlFor="bill-amount" className="micro mb-1.5 block">Amount</label>
              <div className="flex items-baseline gap-1 rounded-2xl border border-line-strong bg-ink px-4 focus-within:border-acid-ink">
                <span className="font-display text-3xl font-semibold text-dim">₦</span>
                <input id="bill-amount" inputMode="numeric" placeholder="0" value={amount ? Number(amount).toLocaleString() : ''} onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 7))} className="h-16 w-full min-w-0 bg-transparent font-display text-3xl font-semibold focus:outline-none" />
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(QUICK[cat] ?? []).map((q) => (
                  <button key={q} onClick={() => setAmount(String(q))} className={cx('h-8 rounded-full border px-3 text-xs font-medium transition-colors', Number(amount) === q ? 'border-acid-ink bg-acid/15 text-fg' : 'border-line text-dim hover:text-fg')}>
                    {naira(q)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Save for one-tap repeats. */}
          {product && !billers.some((b) => b.productId === product.id && b.customerId === customer) && (
            <div className="rounded-2xl border border-line p-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} className="accent-[var(--k-accent)]" />
                <Bookmark className="size-4 text-dim" /> Save for next time
              </label>
              {save && (
                <div className="mt-2 space-y-2">
                  <input value={saveAs} onChange={(e) => setSaveAs(e.target.value)} maxLength={24} placeholder={cat === 'electricity' ? 'Home meter' : cat === 'tv' ? 'Living room DStv' : "Mum's MTN"} className="h-10 w-full rounded-xl border border-line-strong bg-ink px-3 text-sm focus:border-acid-ink focus:outline-none" aria-label="Name" />
                  <label className="flex items-center gap-2 text-xs text-dim">
                    <input type="checkbox" checked={remind} onChange={(e) => setRemind(e.target.checked)} className="accent-[var(--k-accent)]" />
                    {cat === 'tv' ? 'Remind me before the plan runs out (30 days)' : `Remind me on the ${ordinal(today)} of every month`}
                  </label>
                </div>
              )}
            </div>
          )}

          {/* Summary and pay. */}
          <div className="rounded-2xl bg-raise p-4">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="text-dim">You pay</span>
              <span className="font-display text-xl font-semibold">{usdc ? `${usdc} USDC` : '—'}</span>
            </div>
            <p className="mt-0.5 text-right text-xs text-dim">{rate ? `₦${rate.toLocaleString()} per dollar, no other fees` : ''}</p>
            {held !== null && (
              <p className={cx('mt-0.5 text-right text-xs', lacking ? 'text-warn' : 'text-dim')}>
                You have {held.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDC{lacking && <>. <Link to="/app/buy" className="font-medium underline underline-offset-4">Add money</Link></>}
              </p>
            )}
            <Button variant="primary" className="mt-3 h-12 w-full text-base" disabled={busy} why={why} onClick={buy}>
              {busy && <Spin className="size-4" />}
              {!why ? `Buy ${naira(ngn)} ${cat === 'airtime' ? `${pick} airtime` : cat === 'data' ? `${pick} data` : short(pick)}` : !customer ? `Enter the ${customerLabel.toLowerCase()}` : badNumber ? 'Check the phone number' : ngn < min ? `Minimum ${naira(min)}` : ngn > max ? `Maximum ${naira(max)}` : lacking ? 'Not enough USDC' : needsName && !name ? 'Check the number first' : 'Continue'}
            </Button>
          </div>
          {provider === 'mock' && <p className="text-xs text-warn">Test mode: nothing is really bought. Numbers ending 999 fail, so you can see the refund.</p>}
          </>
          )}
        </div>
      </Panel>
      <Panel label="Recent bills">
        {history.needsSignIn ? (
          <SignInPrompt onSignIn={history.signIn} what="your bills" />
        ) : (
          <ul className="divide-y divide-line">
            {(history.data?.items ?? []).length === 0 && (
              <li>
                <Empty icon={<Phone className="size-5" />} title="No bills yet">
                  Airtime, data, power and TV you buy show up here, with electricity tokens to copy.
                </Empty>
              </li>
            )}
            {history.data?.items.map((o) => (
              <motion.li key={o.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="px-5 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 text-sm">
                    <p>{o.product}</p>
                    <p className="text-xs text-dim">
                      {o.customerId}, ₦{o.amountNgn.toLocaleString()}, {o.amountUsdc} USDC, {ago(new Date(o.createdAt).getTime())}
                    </p>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs capitalize">
                    <Dot tone={statusTone[o.status]} /> {statusLabel[o.status] ?? o.status}
                  </span>
                </div>
                {o.token && (
                  <div className="mt-2 rounded-2xl bg-raise p-3.5">
                    <p className="flex items-center gap-1.5 text-xs text-dim">
                      <CheckCircle2 className="size-3.5 text-mint" /> Token for meter {o.customerId}
                    </p>
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <span className="font-mono text-xl font-semibold tracking-wider break-all">{o.token}</span>
                      <CopyText value={o.token} display="Copy" />
                    </div>
                  </div>
                )}
                {o.status === 'refunded' && <p className="mt-1 text-xs text-dim">Refunded in full. {o.error}</p>}
                {o.status === 'awaiting_payment' && (
                  <button
                    onClick={() =>
                      setCancelling({
                        title: 'Cancel this bill?',
                        what: `${naira(o.amountNgn)} ${o.product}`,
                        note: 'It was not paid, so nothing was charged. Once cancelled it can no longer be paid.',
                        run: async () => {
                          await ensureSignedIn()
                          await bills.cancel(address, o.id)
                          await history.reload()
                        },
                      })
                    }
                    className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-dim hover:text-bad"
                  >
                    <X className="size-3" /> Cancel bill
                  </button>
                )}
                {o.category === cat && (o.status === 'delivered' || o.status === 'refunded') && (
                  <button onClick={() => again(o)} className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-dim hover:text-fg">
                    <RotateCcw className="size-3" /> Buy again
                  </button>
                )}
              </motion.li>
            ))}
          </ul>
        )}
      </Panel>
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </div>
  )
}
