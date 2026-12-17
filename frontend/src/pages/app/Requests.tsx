/** Request money: payment links, and asking another Klyro wallet directly. */
import { useEffect, useState } from 'react'
import { DoneButton } from '../../components/DoneButton'
import { useSearchParams } from 'react-router-dom'
import QRCode from 'qrcode'
import { BellRing, Link2 } from 'lucide-react'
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
        <DoneButton />
      </StellarGate>
    </>
  )
}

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
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Field label="Amount (leave empty to let them choose)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
            <AssetPicker value={asset} onChange={setAsset} className="mb-1 h-10 px-4" />
          </div>
          <Field label="What for" placeholder="Lunch on Friday" maxLength={80} value={memo} onChange={(e) => setMemo(e.target.value)} />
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
            disabled={busy || (!!who.trim() && !(Number(amount) > 0))}
            onClick={async () => {
              setBusy(true)
              try {
                let r: { id: string }
                let asked = ''
                if (who.trim()) {
                  // Sent to their app: needs an amount, and you signed in so nobody can ask in your name.
                  const w = await resolveWho(who)
                  await ensureSignedIn()
                  r = await stellar.ask(address, { payer: w.address, asset, amount, memo: memo || undefined })
                  asked = w.label
                } else r = await stellar.createRequest({ to: address, asset, amount: amount || undefined, memo: memo || undefined })
                const url = `${location.origin}/pay/${r.id}`
                const text = `Please pay me ${amount ? `${amount} ${asset}` : `in ${asset}`}${memo ? ` for ${memo}` : ''} with Klyro: ${url}`
                setMade({ url, text, qr: await QRCode.toString(url, { type: 'svg', margin: 0, color: { dark: '#111114', light: '#0000' } }) })
                setAmount('')
                setMemo('')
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
            </div>
          )}
        </div>
      </Panel>
      <Panel label="Your requests">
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
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </div>
  )
}
