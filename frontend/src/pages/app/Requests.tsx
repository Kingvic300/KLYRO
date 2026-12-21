/** Request money: payment links, and asking another Klyro wallet directly. */
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import QRCode from 'qrcode'
import { BellRing, Link2, Plus, Printer, Repeat2, Trash2 } from 'lucide-react'
import { StellarGate } from '../../components/StellarGate'
import { Button, CopyText, Dot, Empty, Field, PageHead, Panel, ago } from '../../components/ui'
import { ShareButtons } from '../../components/ShareButtons'
import { toast } from '../../components/Toast'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { useStore } from '../../lib/store'
import { ensureSignedIn, short, stellar, type Asset, type PayRequest } from '../../lib/stellar'
import { nameFor, resolveWho } from '../../lib/payees'
import { AssetPicker } from '../../components/AssetPicker'

export default function Requests() {
  return (
    <>
      <PageHead title="Request money">Create a payment link or QR code. Anyone with Klyro can pay it in a few taps, and you see it update to paid.</PageHead>
      <StellarGate>
        <RequestsInner />
      </StellarGate>
    </>
  )
}

/** Invoice numbers count up on this device: INV-2026-001, INV-2026-002… */
const nextInvoice = () => {
  const y = new Date().getFullYear()
  const key = `klyro.invoice.${y}`
  const n = Number(localStorage.getItem(key) ?? '0') + 1
  return { id: `INV-${y}-${String(n).padStart(3, '0')}`, commit: () => localStorage.setItem(key, String(n)) }
}
interface Item {
  what: string
  qty: string
  price: string
}
const itemTotal = (items: Item[]) => items.reduce((a, i) => a + (Number(i.qty) || 0) * (Number(i.price) || 0), 0)

const statusTone: Record<PayRequest['status'], 'acid' | 'warn' | 'bad' | 'dim'> = { paid: 'acid', open: 'warn', pending: 'warn', failed: 'bad', expired: 'dim', refunded: 'dim', declined: 'bad', cancelled: 'dim' }

function RequestsInner() {
  const address = useStore((s) => s.stellar!.address)
  const [asset, setAsset] = useState<Asset>('USDC')
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')
  const [params] = useSearchParams()
  const [who, setWho] = useState(() => params.get('who') ?? '')
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<{ url: string; qr: string; text: string } | null>(null)
  const [list, setList] = useState<PayRequest[]>([])
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  // Your own words to send with the link, instead of the default line.
  const [message, setMessage] = useState('')
  // An invoice: numbered, with items that add up to the amount.
  const [invoice, setInvoice] = useState(false)
  const [items, setItems] = useState<Item[]>([{ what: '', qty: '1', price: '' }])
  const [printable, setPrintable] = useState<{ id: string; items: Item[]; total: number; asset: Asset; url: string; memo: string } | null>(null)
  const inv = invoice ? nextInvoice() : null
  const total = itemTotal(items)
  useEffect(() => {
    if (invoice) setAmount(total ? String(Math.round(total * 1e7) / 1e7) : '')
  }, [invoice, total])
  const owed = new Map<string, { usdc: number; xlm: number; n: number }>()
  for (const r of list) {
    if (!r.payer || r.status !== 'open' || !r.amount) continue
    const o = owed.get(r.payer) ?? { usdc: 0, xlm: 0, n: 0 }
    if (r.asset === 'USDC') o.usdc += Number(r.amount)
    else o.xlm += Number(r.amount)
    o.n++
    owed.set(r.payer, o)
  }
  const again = (r: PayRequest) => {
    setAsset(r.asset)
    setAmount(r.amount ?? '')
    setMemo((r.memo ?? '').replace(/^INV-\d{4}-\d{3}: /, ''))
    setWho(r.payer ? (nameFor(r.payer) ?? r.payer) : '')
    setInvoice(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
    toast.info('Filled in', 'Check the details, then create it.')
  }
  const print = () => {
    document.body.classList.add('printing-doc')
    const done = () => (document.body.classList.remove('printing-doc'), window.removeEventListener('afterprint', done))
    window.addEventListener('afterprint', done)
    window.print()
  }
  const load = () => stellar.requests(address).then((r) => setList(r.items), () => {})
  useEffect(() => {
    load()
    const t = setInterval(load, 10_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel label="New request" aside={<Link2 className="size-3.5 text-dim" />}>
        <div className="space-y-4 p-5">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={invoice} onChange={(e) => setInvoice(e.target.checked)} className="size-4 accent-[var(--k-acid)]" />
            Make it an invoice{inv ? <span className="text-dim">, number {inv.id}</span> : null}
          </label>
          {invoice && (
            <div className="space-y-2 rounded-2xl border border-line p-3">
              {items.map((it, i) => (
                <div key={i} className="grid grid-cols-[1fr_4rem_6rem_auto] items-center gap-2">
                  <input aria-label="Item" placeholder="Item" value={it.what} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, what: e.target.value } : x)))} className="h-9 rounded-lg border border-line bg-ink px-2 text-sm" />
                  <input aria-label="Quantity" inputMode="decimal" value={it.qty} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/[^\d.]/g, '') } : x)))} className="h-9 rounded-lg border border-line bg-ink px-2 text-right font-mono text-sm" />
                  <input aria-label="Price each" placeholder="Price" inputMode="decimal" value={it.price} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, price: e.target.value.replace(/[^\d.]/g, '') } : x)))} className="h-9 rounded-lg border border-line bg-ink px-2 text-right font-mono text-sm" />
                  <button type="button" aria-label="Remove item" disabled={items.length === 1} onClick={() => setItems(items.filter((_, j) => j !== i))} className="grid size-8 place-items-center rounded-full text-dim hover:text-bad disabled:opacity-30">
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
              <div className="flex items-center justify-between">
                <button type="button" onClick={() => setItems([...items, { what: '', qty: '1', price: '' }])} className="inline-flex items-center gap-1 text-sm text-dim hover:text-fg">
                  <Plus className="size-3.5" /> Add item
                </button>
                <span className="text-sm font-medium tabular-nums">
                  Total {total.toLocaleString(undefined, { maximumFractionDigits: 7 })} {asset}
                </span>
              </div>
            </div>
          )}
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Field label="Amount (leave empty to let them choose)" inputMode="decimal" value={amount} readOnly={invoice} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
            <AssetPicker value={asset} onChange={setAsset} className="mb-1 h-10 px-4" />
          </div>
          <Field label="What for" placeholder="Lunch on Friday" maxLength={80} value={memo} onChange={(e) => setMemo(e.target.value)} />
          <Field label="Message to send with the link (optional)" placeholder="Hi, here's the link for Friday's lunch" maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)} />
          <Field
            label="Who to ask (optional)"
            placeholder="A contact, @username or phone number"
            value={who}
            onChange={(e) => setWho(e.target.value)}
            hint={who.trim() ? 'If they use Klyro, the request shows up in their app to pay or decline. You also get a link to share.' : 'Leave empty for a link anyone can pay.'}
          />
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || (!!who.trim() && !(Number(amount) > 0)) || (invoice && !(total > 0))}
            onClick={async () => {
              setBusy(true)
              try {
                let r: { id: string }
                let asked = ''
                // An invoice's number leads its memo, so the payer and both records carry it.
                const items0 = items.filter((i) => i.what.trim() && Number(i.qty) > 0 && Number(i.price) > 0)
                const memoText = inv ? `${inv.id}: ${memo || items0.map((i) => i.what.trim()).join(', ')}`.slice(0, 80) : memo
                if (who.trim()) {
                  // Sent to their app: needs an amount, and you signed in so nobody can ask in your name.
                  const w = await resolveWho(who)
                  await ensureSignedIn()
                  r = await stellar.ask(address, { payer: w.address, asset, amount, memo: memoText || undefined })
                  asked = w.label
                } else r = await stellar.createRequest({ to: address, asset, amount: amount || undefined, memo: memoText || undefined })
                const url = `${location.origin}/pay/${r.id}`
                const text = message.trim() ? `${message.trim()} ${url}` : `Please pay me ${amount ? `${amount} ${asset}` : `in ${asset}`}${memoText ? ` for ${memoText}` : ''} with Klyro: ${url}`
                if (inv) {
                  inv.commit()
                  setPrintable({ id: inv.id, items: items0, total, asset, url, memo: memo })
                  setItems([{ what: '', qty: '1', price: '' }])
                  setInvoice(false)
                } else setPrintable(null)
                setMade({ url, text, qr: await QRCode.toString(url, { type: 'svg', margin: 0, color: { dark: '#111114', light: '#0000' } }) })
                setAmount('')
                setMemo('')
                setMessage('')
                setWho('')
                if (asked) toast.success(`Request sent to ${asked}`, 'It is waiting in their Klyro app.')
                load()
              } catch (e) {
                toast.error('Could not create the request', (e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            {who.trim() ? (Number(amount) > 0 ? 'Send request' : 'Add an amount to send it') : 'Create payment link'}
          </Button>
          {made && (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-line p-4">
              <div className="size-44 rounded-2xl bg-white p-3 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: made.qr }} />
              <CopyText value={made.url} className="max-w-full" />
              <ShareButtons url={made.url} text={made.text} />
              {printable && (
                <Button onClick={print}>
                  <Printer className="size-4" /> Print invoice {printable.id}
                </Button>
              )}
            </div>
          )}
          {printable && (
            <div className="print-doc hidden print:block">
              <h2 className="text-2xl font-semibold">Invoice {printable.id}</h2>
              <p className="mt-1 text-sm">{new Date().toLocaleDateString(undefined, { dateStyle: 'long' })}</p>
              {printable.memo && <p className="mt-2 text-sm">{printable.memo}</p>}
              <table className="mt-6 w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="py-2">Item</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Price</th>
                    <th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {printable.items.map((i, k) => (
                    <tr key={k} className="border-b">
                      <td className="py-2">{i.what}</td>
                      <td className="py-2 text-right">{i.qty}</td>
                      <td className="py-2 text-right">{i.price}</td>
                      <td className="py-2 text-right">{((Number(i.qty) || 0) * (Number(i.price) || 0)).toLocaleString(undefined, { maximumFractionDigits: 7 })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-4 text-right text-lg font-semibold">
                Total {printable.total.toLocaleString(undefined, { maximumFractionDigits: 7 })} {printable.asset}
              </p>
              <p className="mt-6 text-sm">Pay with Klyro: {printable.url}</p>
              <div className="mt-3 size-36" dangerouslySetInnerHTML={{ __html: made?.qr ?? '' }} />
            </div>
          )}
        </div>
      </Panel>
      <Panel label="Your requests">
        {owed.size > 0 && (
          <div className="border-b border-line px-5 py-3">
            <p className="micro text-dim">Who owes you</p>
            <ul className="mt-2 space-y-1 text-sm">
              {[...owed.entries()].map(([payer, o]) => (
                <li key={payer} className="flex justify-between gap-3">
                  <span className="truncate">{nameFor(payer) ?? short(payer)}</span>
                  <span className="shrink-0 tabular-nums">
                    {[o.usdc ? `${+o.usdc.toFixed(2)} USDC` : '', o.xlm ? `${+o.xlm.toFixed(4)} XLM` : ''].filter(Boolean).join(' + ')} <span className="text-xs text-dim">({o.n} open)</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {list.length === 0 ? (
          <Empty icon={<Link2 className="size-5" />} title="No requests yet">
            Ask a contact or @username for money, or make a link anyone can pay.
          </Empty>
        ) : (
          <ul className="divide-y divide-line">
            {list.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="text-sm">
                    {r.amount ?? 'Any amount'} {r.asset}
                    {r.memo && <span className="text-dim">, {r.memo}</span>}
                  </p>
                  <p className="flex items-center gap-1 text-xs text-dim">
                    {r.payer && (
                      <>
                        <BellRing className="size-3" /> Asked {nameFor(r.payer) ?? short(r.payer)} ,{' '}
                      </>
                    )}
                    {ago(new Date(r.createdAt).getTime())}
                  </p>
                </div>
                <span className="flex items-center gap-2 text-xs capitalize">
                  <Dot tone={statusTone[r.status]} /> {r.status}
                  {r.cancellable && (
                    <button
                      className="text-dim hover:text-bad"
                      onClick={() =>
                        setCancelling({
                          title: 'Cancel this request?',
                          what: `${r.amount ?? 'Any amount'} ${r.asset}`,
                          note: 'The link stops working and nobody can pay it.',
                          run: async () => {
                            await ensureSignedIn()
                            await stellar.cancelRequest(address, r.id)
                            await load()
                          },
                        })
                      }
                    >
                      Cancel
                    </button>
                  )}
                  <button className="inline-flex items-center gap-0.5 text-dim hover:text-fg" onClick={() => again(r)} aria-label="Request the same again">
                    <Repeat2 className="size-3.5" /> Again
                  </button>
                  {r.paidTx && (
                    <a className="text-acid-ink" href={`/receipt/${r.paidTx}`}>
                      receipt
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <PriceList
        onCharge={async (name, price, a) => {
          try {
            const r = await stellar.createRequest({ to: address, asset: a, amount: price, memo: name.slice(0, 80) })
            const url = `${location.origin}/pay/${r.id}`
            setPrintable(null)
            setMade({ url, text: `${name}: ${price} ${a}. Pay with Klyro: ${url}`, qr: await QRCode.toString(url, { type: 'svg', margin: 0, color: { dark: '#111114', light: '#0000' } }) })
            window.scrollTo({ top: 0, behavior: 'smooth' })
            load()
          } catch (e) {
            toast.error('Could not make the link', (e as Error).message)
          }
        }}
      />
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </div>
  )
}

/** A trader's price list, kept on this device: tap a product to make its payment link and QR code. */
function PriceList({ onCharge }: { onCharge: (name: string, price: string, asset: Asset) => void }) {
  const [list, setList] = useState<{ name: string; price: string; asset: Asset }[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('klyro.priceList') ?? '[]')
    } catch {
      return []
    }
  })
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const save = (l: typeof list) => (setList(l), localStorage.setItem('klyro.priceList', JSON.stringify(l)))
  return (
    <Panel className="lg:col-span-2" label="Price list">
      <div className="p-5">
        <p className="text-sm text-dim">Save what you sell. Tap a product to make a payment link and QR code for it. Kept on this device.</p>
        <form
          className="mt-3 grid grid-cols-[1fr_7rem_auto] items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim() || !(Number(price) > 0)) return
            save([...list, { name: name.trim(), price, asset: 'USDC' }])
            setName('')
            setPrice('')
          }}
        >
          <Field label="Product" placeholder="Jollof rice" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <Field label="Price (USDC)" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} />
          <Button type="submit" className="mb-0.5" disabled={!name.trim() || !(Number(price) > 0)}>
            <Plus className="size-4" /> Add
          </Button>
        </form>
        {list.length > 0 && (
          <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((p, i) => (
              <li key={i} className="flex items-center gap-2 rounded-2xl border border-line p-2 pl-4">
                <button className="min-w-0 flex-1 text-left" onClick={() => onCharge(p.name, p.price, p.asset)}>
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-dim tabular-nums">
                    {p.price} {p.asset}, tap to charge
                  </span>
                </button>
                <button aria-label={`Remove ${p.name}`} onClick={() => save(list.filter((_, j) => j !== i))} className="grid size-8 place-items-center rounded-full text-dim hover:text-bad">
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}
