import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { CheckCircle2, ExternalLink, Share2, XCircle } from 'lucide-react'
import { Mark } from '../components/Logo'
import { Button, CopyText } from '../components/ui'
import { short, stellar } from '../lib/stellar'

type R = Awaited<ReturnType<typeof stellar.receipt>>

/** Public, shareable proof of a Klyro payment. */
export default function Receipt() {
  const { hash = '' } = useParams()
  const [r, setR] = useState<R | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    stellar.receipt(hash).then(setR, (e: Error) => setError(e.message))
  }, [hash])
  return (
    <main className="grid min-h-dvh place-items-center bg-ink p-6">
      <div className="card w-full max-w-md p-6">
        <Link to="/" className="mb-6 inline-flex items-center gap-2">
          <Mark className="size-7" blink={false} />
          <span className="font-display font-semibold">Klyro receipt</span>
        </Link>
        {error && <p className="text-sm text-bad">{error}</p>}
        {!r && !error && <p className="text-sm text-dim">Loading…</p>}
        {r && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              {r.status === 'confirmed' ? <CheckCircle2 className="size-8 text-mint" /> : <XCircle className="size-8 text-bad" />}
              <div>
                <p className="font-display text-xl font-semibold">{r.title}</p>
                <p className="text-sm capitalize text-dim">
                  {r.status} · {new Date(r.at).toLocaleString()}
                </p>
              </div>
            </div>
            <dl className="divide-y divide-line rounded-xl border border-line text-sm">
              {r.payments.map((p, i) => (
                <div key={i} className="flex justify-between gap-3 px-4 py-2.5">
                  <dt className="text-dim">To {short(p.counterparty)}</dt>
                  <dd className="font-mono">
                    {p.delta.replace('-', '')} {p.asset}
                  </dd>
                </div>
              ))}
              <div className="flex justify-between px-4 py-2.5">
                <dt className="text-dim">From</dt>
                <dd>
                  <CopyText value={r.from} display={short(r.from)} />
                </dd>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <dt className="text-dim">Network</dt>
                <dd>Stellar {r.network}</dd>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <dt className="text-dim">Fee</dt>
                <dd>Paid by {r.feePaidBy}</dd>
              </div>
              <div className="flex justify-between gap-3 px-4 py-2.5">
                <dt className="text-dim">Transaction</dt>
                <dd>
                  <CopyText value={r.hash} display={short(r.hash)} />
                </dd>
              </div>
            </dl>
            <div className="flex gap-2">
              <a href={r.explorer} target="_blank" rel="noreferrer" className="flex-1">
                <Button className="w-full">
                  Verify on Stellar Expert <ExternalLink className="size-3.5" />
                </Button>
              </a>
              {'share' in navigator && (
                <Button onClick={() => navigator.share({ title: 'Klyro receipt', url: location.href }).catch(() => {})}>
                  <Share2 className="size-4" />
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
