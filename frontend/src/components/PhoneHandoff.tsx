import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Loader2 } from 'lucide-react'
import { CopyText, Skeleton } from './ui'
import { toast } from './Toast'
import { adoptStellarSession, handoff, type StellarSession } from '../lib/stellar'

/**
 * A QR code that opens Klyro on a phone. The phone signs in with its passkey and approves this
 * browser, which is waiting: it then signs in to the same wallet by itself (like WhatsApp Web).
 * Without a Klyro server it falls back to a plain link.
 */
export function PhoneHandoff({ intro }: { intro?: string }) {
  const [id, setId] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [round, setRound] = useState(0)
  const url = `${location.origin}/app${id ? `?handoff=${id}` : ''}`
  const [qr, setQr] = useState<string | null>(null)

  // A fresh sign-in request (again whenever one expires).
  useEffect(() => {
    let live = true
    handoff.start().then(
      (h) => live && setId(h.id),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [round])
  useEffect(() => {
    if (!id && !failed) return
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111114', light: '#ffffff' } }).then(setQr, () => setQr(null))
  }, [url, id, failed])
  // Wait for the phone to approve.
  useEffect(() => {
    if (!id) return
    const t = setInterval(async () => {
      const r = await handoff.poll(id).catch(() => null)
      if (!r || r.status === 'pending') return
      clearInterval(t)
      if (r.status !== 'approved') return setRound((x) => x + 1)
      const { acct } = adoptStellarSession(r as StellarSession)
      toast.success('Signed in from your phone', `Welcome, ${acct.passkey.label}. Payments still ask for your phone's passkey.`)
    }, 2000)
    return () => clearInterval(t)
  }, [id])

  return (
    <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
      <div className="mx-auto shrink-0 rounded-2xl bg-white p-3 shadow-[var(--k-shadow)] sm:mx-0" data-qr-url={id ? url : undefined}>
        {qr ? <div className="size-44 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} /> : <Skeleton className="size-44" />}
      </div>
      <div className="max-w-md space-y-3">
        {intro && <p className="text-sm text-dim">{intro}</p>}
        <ol className="space-y-1 text-sm">
          <li>1. Scan the code with your phone camera</li>
          <li>2. Create your wallet or sign in, with Face ID or your fingerprint</li>
          <li>3. Tap Approve on your phone: this browser signs in by itself</li>
        </ol>
        {id && (
          <p className="flex items-center gap-2 text-xs text-dim">
            <Loader2 className="size-3.5 animate-spin" /> Waiting for your phone…
          </p>
        )}
        <p className="text-xs text-dim">
          Or open this link on your phone: <CopyText value={url} display={`${location.host}/app`} className="font-mono" />
        </p>
      </div>
    </div>
  )
}
