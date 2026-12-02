import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import { BadgeCheck, CheckCircle2, Clock, Loader2, Phone, Plug, ShieldCheck, Tv, Wifi } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, CopyText, Dot, Field, PageHead, Panel, ago, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { bills, ensureSignedIn, onramp, type BillProduct } from '../../lib/stellar'

const CATS = [
  { id: 'airtime', label: 'Airtime', icon: Phone },
  { id: 'data', label: 'Data', icon: Wifi },
  { id: 'electricity', label: 'Electricity', icon: Plug },
  { id: 'tv', label: 'TV', icon: Tv },
] as const

const statusTone = { delivered: 'acid', paid: 'warn', awaiting_payment: 'dim', failed: 'bad', refunded: 'dim' } as const
const statusLabel = { delivered: 'Delivered', paid: 'Processing', awaiting_payment: 'Not paid', failed: 'Failed', refunded: 'Refunded' } as const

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
  const [customer, setCustomer] = useState('')
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const history = usePrivate((a) => bills.list(a))

  useEffect(() => {
    setLoaded(false)
    bills.catalog(cat).then(
      (r) => {
        setItems(r.items)
        setRate(r.ngnPerUsd)
        setProvider(r.provider)
        setNeedsCustomer(!!r.needsCustomer)
        setProductId(r.items[0]?.id ?? '')
        setOff('')
        setLoaded(true)
      },
      (e: Error) => (setOff(e.message), setItems([]), setLoaded(true)),
    )
    setName('')
  }, [cat])

  // While a bill is with the provider, check back until it's delivered or refunded.
  const processing = history.data?.items.some((o) => o.status === 'paid')
  useEffect(() => {
    if (!processing) return
    const t = setInterval(() => history.reload(), 10_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processing])

  const product = items.find((p) => p.id === productId)
  const ngn = product?.amountNgn ?? Number(amount)
  const usdc = ngn && rate ? (Math.ceil((ngn / rate) * 100) / 100).toFixed(2) : ''
  const customerLabel = product?.customer === 'meter' ? 'Meter number' : product?.customer === 'smartcard' ? 'Smartcard / IUC number' : 'Phone number'
  const needsName = product && product.customer !== 'phone'

  async function buy() {
    if (!product) return
    setBusy(true)
    try {
      await ensureSignedIn()
      const o = await bills.order(address, { productId: product.id, customerId: customer.trim(), amountNgn: product.amountNgn ? undefined : ngn })
      const sent = await reviewStellar({ type: 'transfer', asset: 'USDC', to: o.to, amount: o.amountUsdc }, { requestId: o.requestId })
      if (sent) {
        await history.reload()
        toast.success('Bill paid', provider === 'linq' ? 'Your airtime usually arrives within a minute.' : product.category === 'electricity' ? 'Your token is below.' : 'Delivered.')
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
          <div className="grid grid-cols-4 gap-2">
            {CATS.map((c) => (
              <button key={c.id} onClick={() => setCat(c.id)} className={cx('flex flex-col items-center gap-1.5 rounded-2xl border py-3 text-xs', cat === c.id ? 'border-acid bg-acid/15 text-acid-ink' : 'border-line text-dim hover:text-fg')}>
                <c.icon className="size-5" /> {c.label}
              </button>
            ))}
          </div>
          {off ? (
            <p className="rounded-xl bg-raise px-4 py-3 text-sm text-dim">{off}</p>
          ) : loaded && items.length === 0 ? (
            <div className="space-y-2 rounded-xl bg-raise px-4 py-4">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-panel px-2.5 py-1 text-xs text-dim"><Clock className="size-3.5" /> Coming soon</span>
              <p className="text-sm text-dim">{CATS.find((c) => c.id === cat)?.label} payments are coming soon. Airtime works today.</p>
            </div>
          ) : needsCustomer && verified.data === false ? (
            <div className="space-y-3 rounded-xl bg-raise px-4 py-4">
              <p className="flex items-center gap-2 text-sm font-medium"><ShieldCheck className="size-4" /> Verify your NIN once</p>
              <p className="text-sm text-dim">Our payment partner needs to know who you are before paying bills. It's the same check as buying with naira, and you only do it once.</p>
              <Link to="/app/buy" className="inline-flex h-10 items-center rounded-full bg-fg px-4 text-sm font-medium text-ink">Verify now</Link>
            </div>
          ) : (
          <>
          <label className="block">
            <span className="micro mb-1.5 block">{cat === 'airtime' ? 'Network' : cat === 'electricity' ? 'Distribution company' : 'Plan'}</span>
            <select value={productId} onChange={(e) => (setProductId(e.target.value), setName(''))} className="h-11 w-full rounded-xl border border-line-strong bg-ink px-3 text-sm">
              {items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.amountNgn ? ` · ₦${p.amountNgn.toLocaleString()}` : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end gap-2">
            <Field className="flex-1" label={customerLabel} inputMode="numeric" value={customer} onChange={(e) => (setCustomer(e.target.value.replace(/[^\d]/g, '')), setName(''))} />
            {needsName && (
              <Button
                className="mb-0.5"
                disabled={customer.length < 6}
                onClick={() =>
                  bills.verify(productId, customer).then(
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
            <p className="flex items-center gap-2 text-sm text-mint">
              <BadgeCheck className="size-4" /> {name}
            </p>
          )}
          {!product?.amountNgn && <Field label="Amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} suffix="NGN" />}
          {usdc && (
            <p className="text-sm text-dim">
              You pay <span className="font-mono text-fg">{usdc} USDC</span> at ₦{rate.toLocaleString()} per dollar. No other fees.
            </p>
          )}
          <Button variant="primary" className="w-full" disabled={busy || !product || customer.length < 6 || !(ngn >= (provider === 'linq' ? 100 : 50)) || (!!needsName && !name)} onClick={buy}>
            {busy && <Loader2 className="size-4 animate-spin" />} Pay {product?.provider ?? ''}
          </Button>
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
            {(history.data?.items ?? []).length === 0 && <li className="px-5 py-4 text-sm text-dim">No bills yet.</li>}
            {history.data?.items.map((o) => (
              <motion.li key={o.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="px-5 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 text-sm">
                    <p>{o.product}</p>
                    <p className="text-xs text-dim">
                      {o.customerId} · ₦{o.amountNgn.toLocaleString()} · {o.amountUsdc} USDC · {ago(new Date(o.createdAt).getTime())}
                    </p>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs capitalize">
                    <Dot tone={statusTone[o.status]} /> {statusLabel[o.status] ?? o.status}
                  </span>
                </div>
                {o.token && (
                  <p className="mt-2 flex items-center gap-2 rounded-lg bg-raise px-3 py-2 text-sm">
                    <CheckCircle2 className="size-4 text-mint" /> Token <CopyText value={o.token} />
                  </p>
                )}
                {o.status === 'refunded' && <p className="mt-1 text-xs text-dim">Refunded in full. {o.error}</p>}
              </motion.li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}
