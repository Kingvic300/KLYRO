import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { CopyText, Skeleton } from './ui'

/** A QR code that opens Klyro on a phone, where the person signs in and confirms with Face ID or a fingerprint. */
export function PhoneHandoff({ intro }: { intro?: string }) {
  const url = `${location.origin}/app`
  const [qr, setQr] = useState<string | null>(null)
  useEffect(() => {
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111114', light: '#ffffff' } }).then(setQr, () => setQr(null))
  }, [url])
  return (
    <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
      <div className="mx-auto shrink-0 rounded-2xl bg-white p-3 shadow-[var(--k-shadow)] sm:mx-0">
        {qr ? <div className="size-44 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} /> : <Skeleton className="size-44" />}
      </div>
      <div className="max-w-md space-y-3">
        {intro && <p className="text-sm text-dim">{intro}</p>}
        <ol className="space-y-1 text-sm">
          <li>1. Scan the code with your phone camera</li>
          <li>2. Open the link and create your wallet, or sign in</li>
          <li>3. Choose Face ID or fingerprint when asked</li>
        </ol>
        <p className="text-xs text-dim">
          Or open this link on your phone: <CopyText value={url} className="font-mono" />
        </p>
      </div>
    </div>
  )
}
