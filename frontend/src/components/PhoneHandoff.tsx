import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Lock } from 'lucide-react'
import { CopyText, Skeleton, cx } from './ui'
import { toast } from './Toast'
import { adoptStellarSession, handoff, type StellarSession } from '../lib/stellar'
import { Spin } from './Spin'

/**
 * A QR code that opens Klyro on a phone. The phone signs in with its passkey and approves this
 * browser, which is waiting: it then signs in to the same wallet by itself (like WhatsApp Web).
 * Without a Klyro server it falls back to a plain link.
 */
export function PhoneHandoff({ intro, compact = false, steps }: { intro?: string; compact?: boolean; steps?: string[] }) {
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
      toast.success('Signed in from your phone', `Welcome, ${acct.passkey.label}. Payments still ask for your phone's fingerprint or face.`)
    }, 2000)
    return () => clearInterval(t)
  }, [id])

  return (
    <div className={cx('flex flex-col gap-6', compact ? 'items-center text-center' : 'sm:flex-row sm:items-center')}>
      <div className="mx-auto shrink-0 rounded-2xl bg-white p-3 shadow-[var(--k-shadow)] sm:mx-0" data-qr-url={id ? url : undefined}>
        {qr ? <div className="size-44 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} /> : <Skeleton className="size-44" />}
      </div>
      <div className={cx('max-w-md space-y-3', compact && 'text-left')}>
        {intro && <p className="text-sm text-dim">{intro}</p>}
        <ol className="space-y-1 text-sm">
          {(steps ?? ['Scan the code with your phone camera', 'Create your wallet or sign in, with Face ID or your fingerprint', 'Tap Approve on your phone: this browser signs in by itself']).map((x, i) => (
            <li key={x}>
              {i + 1}. {x}
            </li>
          ))}
        </ol>
        <p className="flex gap-2 rounded-xl bg-raise px-3 py-2 text-xs text-dim">
          <Lock className="mt-0.5 size-3.5 shrink-0" />
          <span>
            <span className="font-medium text-fg">Set a screen lock on your phone first.</span> Fingerprint or face sign-in only works when your phone has a PIN, Face ID or fingerprint lock. Add one in your phone's settings, then scan again.
          </span>
        </p>
        {id && (
          <p className="flex items-center gap-2 text-xs text-dim">
            <Spin className="size-3.5" /> Waiting for your phone…
          </p>
        )}
        <p className="text-xs text-dim">
          Or open this link on your phone: <CopyText value={url} display={`${location.host}/app`} className="font-mono" />
        </p>
      </div>
    </div>
  )
}
