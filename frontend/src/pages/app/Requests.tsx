import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Link2 } from 'lucide-react'
import { StellarGate } from '../../components/StellarGate'
import { Button, CopyText, Dot, Empty, Field, PageHead, Panel, ago } from '../../components/ui'
import { ShareButtons } from '../../components/ShareButtons'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { stellar, type Asset, type PayRequest } from '../../lib/stellar'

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

const statusTone: Record<PayRequest['status'], 'acid' | 'warn' | 'bad' | 'dim'> = { paid: 'acid', open: 'warn', pending: 'warn', failed: 'bad', expired: 'dim', refunded: 'dim' }

function RequestsInner() {
  const address = useStore((s) => s.stellar!.address)
  const [asset, setAsset] = useState<Asset>('USDC')
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')
  const [made, setMade] = useState<{ url: string; qr: string; text: string } | null>(null)
  const [list, setList] = useState<PayRequest[]>([])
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
            <button onClick={() => setAsset(asset === 'USDC' ? 'XLM' : 'USDC')} className="mb-1 h-10 rounded-full border border-line px-4 font-mono text-sm">
              {asset}
            </button>
          </div>
          <Field label="What for" placeholder="Lunch on Friday" maxLength={80} value={memo} onChange={(e) => setMemo(e.target.value)} />
          <Button
            variant="primary"
            className="w-full"
            onClick={async () => {
              try {
                const r = await stellar.createRequest({ to: address, asset, amount: amount || undefined, memo: memo || undefined })
                const url = `${location.origin}/pay/${r.id}`
                const text = `Please pay me ${amount ? `${amount} ${asset}` : `in ${asset}`}${memo ? ` for ${memo}` : ''} with Klyro: ${url}`
                setMade({ url, text, qr: await QRCode.toString(url, { type: 'svg', margin: 0, color: { dark: '#111114', light: '#0000' } }) })
                setAmount('')
                setMemo('')
                load()
              } catch (e) {
                toast.error('Could not create the request', (e as Error).message)
              }
            }}
          >
            Create payment link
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
          <Empty icon={<Link2 className="size-5" />} title="No requests yet" />
        ) : (
          <ul className="divide-y divide-line">
            {list.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="text-sm">
                    {r.amount ?? 'Any amount'} {r.asset}
                    {r.memo && <span className="text-dim"> · {r.memo}</span>}
                  </p>
                  <p className="text-xs text-dim">{ago(new Date(r.createdAt).getTime())}</p>
                </div>
                <span className="flex items-center gap-2 text-xs capitalize">
                  <Dot tone={statusTone[r.status]} /> {r.status}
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
    </div>
  )
}
