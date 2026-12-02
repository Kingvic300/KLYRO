import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Skeleton, cx } from './ui'

/** A scannable QR code for `url`: black on white, so phone cameras read it in dark mode too. */
export function QrCode({ url, className }: { url: string | null; className?: string }) {
  const [svg, setSvg] = useState<string | null>(null)
  useEffect(() => {
    if (!url) return setSvg(null)
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111114', light: '#ffffff' } }).then(setSvg, () => setSvg(null))
  }, [url])
  return (
    <div className={cx('shrink-0 rounded-2xl bg-white p-3 shadow-[var(--k-shadow)]', className)} data-qr-url={url ?? undefined}>
      {svg ? <div className="size-40 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: svg }} /> : <Skeleton className="size-40" />}
    </div>
  )
}
