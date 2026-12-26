import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCircle2, Copy, ExternalLink, ImageDown, MessageCircle, Repeat2, Undo2, XCircle } from 'lucide-react'
import { Mark } from '../components/Logo'
import { Button, CopyText, Segmented, SkeletonPanel } from '../components/ui'
import { arrivesText, myAddress, short, stellar } from '../lib/stellar'
import { shareReceipt } from '../lib/receiptImage'
import { toast, ErrorToast } from '../components/Toast'
import { txTransitionName } from '../lib/viewTransition'
import { TokenLogo } from '../components/TokenLogo'
import { Spin } from '../components/Spin'
import { fmtNgn, nairaOn } from '../lib/worth'
import { payLink } from '../lib/payees'
import { useStellarConfig } from '../components/StellarGate'

type R = Awaited<ReturnType<typeof stellar.receipt>>

/** Public, shareable proof of a Klyro payment. */
export default function Receipt() {
  const { hash = '' } = useParams()
  const [r, setR] = useState<R | null>(null)
  const cfg = useStellarConfig()
  const [error, setError] = useState('')
  const [drawing, setDrawing] = useState(false)
  // Each payment in naira at its day's market rate, for people who keep records in naira. Missing when there is no rate.
  const [naira, setNaira] = useState<({ ngn: number; perDollar: number } | null)[]>([])
  useEffect(() => {
    stellar.receipt(hash).then(setR, (e: Error) => setError(e.message))
  }, [hash])
  useEffect(() => {
    if (!r) return
    let live = true
    Promise.all(r.payments.map((p) => nairaOn(p.asset, Math.abs(Number(p.delta)), r.at).catch(() => null))).then((n) => live && setNaira(n))
    return () => {
      live = false
    }
  }, [r])
  // Which money the receipt shows: the token amount, its naira value, or both. Kept for the next receipt.
  const [show, setShow] = useState<'both' | 'naira' | 'usd'>(() => (localStorage.getItem('klyro.receiptShow') as 'both' | 'naira' | 'usd') || 'both')
  const pick = (v: 'both' | 'naira' | 'usd') => (setShow(v), localStorage.setItem('klyro.receiptShow', v))
  const hasNaira = naira.some(Boolean)
  // A line of your own on the shared image (an invoice number, "rent for March"). Not saved anywhere.
  const [note, setNote] = useState('')
  const day = r ? new Date(r.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
  const navigate = useNavigate()
  // Came from inside Klyro: back to that screen. Opened from a shared link: the wallet, or the home page.
  const back = () => ((window.history.state?.idx ?? 0) > 0 ? navigate(-1) : navigate(myAddress() ? '/app' : '/'))
  return (
    <main className="grid min-h-dvh place-items-center bg-ink p-6">
      <div className="card w-full max-w-md p-6">
        <div className="mb-6 flex items-center justify-between gap-3">
          <Link to="/" className="inline-flex items-center gap-2">
            <Mark className="size-7" blink={false} />
            <span className="font-display font-semibold">Klyro receipt</span>
          </Link>
          <button type="button" onClick={back} className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm text-dim transition-colors hover:bg-raise hover:text-fg">
            <ArrowLeft className="size-4" /> Back
          </button>
        </div>
        <ErrorToast message={error} title="Receipt" />
        {error && <p className="text-sm text-dim">No receipt to show.</p>}
        {!r && !error && <SkeletonPanel rows={4} />}
        {r && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <span style={{ viewTransitionName: txTransitionName(hash) }}>{r.status === 'confirmed' ? <CheckCircle2 className="size-8 text-mint" /> : <XCircle className="size-8 text-bad" />}</span>
              <div>
                <p className="font-display text-xl font-semibold">{r.title}</p>
                <p className="text-sm capitalize text-dim">
                  {r.status}, {new Date(r.at).toLocaleString()}
                </p>
              </div>
            </div>
            {hasNaira && (
              <Segmented
                value={show}
                onChange={pick}
                options={[
                  { value: 'both', label: 'Both' },
                  { value: 'naira', label: 'Naira' },
                  { value: 'usd', label: 'Dollars' },
                ]}
              />
            )}
            <dl className="divide-y divide-line rounded-xl border border-line text-sm">
              {r.payments.map((p, i) => {
                const n = r.payments.length > 1 ? ` ${i + 1}` : ''
                return (
                  <div key={i} className="divide-y divide-line">
                    <div className={show === 'naira' && naira[i] ? 'hidden' : 'flex justify-between gap-3 px-4 py-2.5'}>
                      <dt className="text-dim">Amount{n}</dt>
                      <dd className="font-mono font-medium">
                        {p.delta.replace('-', '')} {p.asset}
                      </dd>
                    </div>
                    {naira[i] && show !== 'usd' && (
                      <div className="flex justify-between gap-3 px-4 py-2.5">
                        <dt className="text-dim">In naira{n}</dt>
                        <dd className="text-right">
                          <span className="font-mono font-medium">{fmtNgn(naira[i]!.ngn)}</span>
                          <span className="block text-xs text-dim">
                            Market rate on {day}: ₦{naira[i]!.perDollar.toLocaleString('en-NG', { maximumFractionDigits: 2 })} per $1
                          </span>
                        </dd>
                      </div>
                    )}
                    <div className="flex justify-between gap-3 px-4 py-2.5">
                      <dt className="text-dim">To{n}</dt>
                      <dd>
                        <CopyText value={p.counterparty} display={short(p.counterparty)} />
                      </dd>
                    </div>
                  </div>
                )
              })}
              {r.arrives && (
                <div className="flex justify-between gap-3 px-4 py-2.5">
                  <dt className="shrink-0 text-dim">{r.arrives.state === 'arrived' ? 'They got' : 'They get'}</dt>
                  <dd className="text-right">
                    {r.arrives.state === 'returned' ? 'Nothing: the money goes back to the sender' : <span className="inline-flex items-center gap-1.5 font-medium"><TokenLogo symbol={r.arrives.asset} network={r.arrives.network} className="size-5 shrink-0" /> {arrivesText(r.arrives)}</span>}
                    {r.arrives.state === 'on_the_way' && <span className="block text-xs text-dim">On its way</span>}
                  </dd>
                </div>
              )}
              {r.paidWith && (
                <div className="flex justify-between gap-3 px-4 py-2.5">
                  <dt className="text-dim">Paid with</dt>
                  <dd className="inline-flex items-center gap-1.5">
                    <TokenLogo symbol={r.paidWith.asset} network={r.paidWith.network} className="size-5" /> {r.paidWith.amount} {r.paidWith.asset} on {r.paidWith.network}
                  </dd>
                </div>
              )}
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
              {r.appFee && (
                <div className="flex justify-between gap-3 px-4 py-2.5">
                  <dt className="text-dim">Merchant fee</dt>
                  <dd className="text-right">
                    {+r.appFee.amount} {r.appFee.asset} <span className="text-dim">paid by {r.appFee.app}</span>
                  </dd>
                </div>
              )}
              <div className="px-4 py-2.5">
                <dt className="text-dim">Transaction ID</dt>
                <dd className="mt-1">
                  <CopyText value={r.hash} className="w-full justify-between text-left [&>span:first-child]:break-all [&>span:first-child]:whitespace-normal" />
                </dd>
              </div>
            </dl>
            <label className="block">
              <span className="mb-1 block text-xs text-dim">Note on the image (optional)</span>
              <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} placeholder="Rent for March" className="h-10 w-full rounded-xl border border-line bg-ink px-3 text-sm" />
            </label>
            <Button
              variant="primary"
              className="h-12 w-full text-base"
              disabled={drawing}
              onClick={async () => {
                setDrawing(true)
                try {
                  const how = await shareReceipt({ ...r, note: note.trim() || undefined, naira: show !== 'usd' && naira.length === 1 && naira[0] ? `${fmtNgn(naira[0].ngn)} on ${day}` : undefined }, location.href)
                  if (how === 'downloaded') toast.success('Receipt image saved', 'Attach it in WhatsApp, or send the link.')
                } catch (e) {
                  toast.error('Could not make the image', (e as Error).message)
                } finally {
                  setDrawing(false)
                }
              }}
            >
              {drawing ? <Spin className="size-4" /> : <ImageDown className="size-4" />} Share receipt image
            </Button>
            <div className="flex gap-2">
              <Button
                className="flex-1"
                onClick={() => {
                  const lines = [
                    `Klyro receipt: ${r.title}`,
                    `Status: ${r.status}, ${new Date(r.at).toLocaleString()}`,
                    ...r.payments.flatMap((p, i) => [
                      `Amount: ${p.delta.replace('-', '')} ${p.asset}${naira[i] ? ` (${fmtNgn(naira[i]!.ngn)} at ${day}'s market rate)` : ''}`,
                      `To: ${p.counterparty}`,
                    ]),
                    ...(r.arrives && r.arrives.state !== 'returned' ? [`They get: ${arrivesText(r.arrives)}`] : []),
                    ...(r.paidWith ? [`Paid with: ${r.paidWith.amount} ${r.paidWith.asset} on ${r.paidWith.network}`] : []),
                    `From: ${r.from}`,
                    `Network: Stellar ${r.network}`,
                    `Transaction ID: ${r.hash}`,
                    location.href,
                  ]
                  navigator.clipboard.writeText(lines.join('\n')).then(
                    () => toast.success('Receipt copied', 'Paste it in a chat or email.'),
                    () => toast.error('Could not copy', 'Select the text and copy it instead.'),
                  )
                }}
              >
                <Copy className="size-4" /> Copy as text
              </Button>
              {r.from === myAddress() && r.payments.length === 1 && r.payments[0].delta.startsWith('-') && (
                <Link to={`/app/pay?to=${encodeURIComponent(r.payments[0].counterparty)}&amount=${encodeURIComponent(r.payments[0].delta.replace('-', ''))}&asset=${r.payments[0].asset}`} className="flex-1">
                  <Button className="w-full">
                    <Repeat2 className="size-4" /> Send again
                  </Button>
                </Link>
              )}
              {/* Money a person sent you: send the same back. Not for naira buys, which Klyro's fee payer forwards. */}
              {r.status === 'confirmed' && r.from !== myAddress() && !!cfg && r.from !== cfg.paymaster && r.payments.length === 1 && r.payments[0].counterparty === myAddress() && (
                <Link to={payLink({ to: r.from, amount: r.payments[0].delta.replace('-', ''), unit: r.payments[0].asset as Parameters<typeof payLink>[0]['unit'] })} className="flex-1">
                  <Button className="w-full">
                    <Undo2 className="size-4" /> Send back
                  </Button>
                </Link>
              )}
            </div>
            <div className="flex gap-2">
              <a href={`https://wa.me/?text=${encodeURIComponent(`Klyro receipt: ${r.title}. ${location.href}`)}`} target="_blank" rel="noreferrer" className="flex-1">
                <Button className="w-full">
                  <MessageCircle className="size-4" /> Send link on WhatsApp
                </Button>
              </a>
              <a href={r.explorer} target="_blank" rel="noreferrer" className="flex-1">
                <Button className="w-full">
                  Verify <ExternalLink className="size-3.5" />
                </Button>
              </a>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
