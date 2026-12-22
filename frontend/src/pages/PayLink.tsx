/** The page behind every /pay link. */
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import QRCode from 'qrcode'
import { CheckCircle2 } from 'lucide-react'
import { Mark } from '../components/Logo'
import { Button } from '../components/ui'
import { payLinkName, short, stellar, type PayRequest } from '../lib/stellar'
import { ErrorToast } from '../components/Toast'
import PayName from './PayName'

/** /pay/<id>: a Klyro ID (pay any amount, from any wallet), or one payment request. */
export default function PayLink() {
  const { id = '' } = useParams()
  const name = payLinkName(`/pay/${id}`)
  return name ? <PayName key={name} name={name} /> : <Request key={id} id={id} />
}

/** One payment request: who is asking, how much, and a way to pay. */
function Request({ id }: { id: string }) {
  const [r, setR] = useState<PayRequest | null>(null)
  const [qr, setQr] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const load = () => stellar.request(id).then(setR, (e: Error) => setError(e.message))
    load()
    QRCode.toString(location.href, { type: 'svg', margin: 0, color: { dark: '#111114', light: '#0000' } }).then(setQr)
    const t = setInterval(load, 8_000)
    return () => clearInterval(t)
  }, [id])
  return (
    <main className="grid min-h-dvh place-items-center bg-ink p-6">
      <div className="card w-full max-w-sm p-6 text-center">
        <Link to="/" className="mb-6 inline-flex items-center gap-2">
          <Mark className="size-7" blink={false} />
          <span className="font-display font-semibold">Klyro Pay</span>
        </Link>
        <ErrorToast message={error} title="Payment link" />
        {error && !r && <p className="text-sm text-dim">Nothing to show for this link.</p>}
        {r && (
          <div className="space-y-4">
            <p className="text-sm text-dim">{short(r.to)} is requesting</p>
            <p className="font-display text-4xl font-semibold">
              {r.amount ?? 'Any amount'} <span className="text-dim">{r.asset}</span>
            </p>
            {r.memo && <p className="text-sm">“{r.memo}”</p>}
            {r.status === 'paid' ? (
              <p className="flex items-center justify-center gap-2 text-mint">
                <CheckCircle2 className="size-5" /> Paid
                {r.paidTx && (
                  <Link className="text-acid-ink underline" to={`/receipt/${r.paidTx}`}>
                    receipt
                  </Link>
                )}
              </p>
            ) : r.status !== 'open' ? (
              <p className="text-sm capitalize text-warn">{r.status}</p>
            ) : (
              <>
                <div className="mx-auto size-44 rounded-2xl bg-white p-3 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} />
                <Link to={`/app/pay?request=${r.id}`}>
                  <Button variant="primary" className="w-full">
                    Pay with Klyro
                  </Button>
                </Link>
                <p className="text-xs text-dim">Stellar {r.network}. Klyro adds no fee for the payer.</p>
              </>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
