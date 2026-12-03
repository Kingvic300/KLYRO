import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Skeleton, cx } from './ui'

/**
 * A scannable QR code for `url`: black on white, so phone cameras read it in dark mode too. A
 * line sweeps it to say "scan me": thin and see-through, so a camera still reads the code (QR error
 * correction covers it), and hidden for people who ask for reduced motion.
 */
export function QrCode({ url, className, scanLine = true }: { url: string | null; className?: string; scanLine?: boolean }) {
  const [svg, setSvg] = useState<string | null>(null)
  useEffect(() => {
    if (!url) return setSvg(null)
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111114', light: '#ffffff' } }).then(setSvg, () => setSvg(null))
  }, [url])
  return (
    <div className={cx('shrink-0 rounded-2xl bg-white p-3 shadow-[var(--k-shadow)]', className)} data-qr-url={url ?? undefined}>
      {svg ? (
        <div className="relative size-40">
          <div className="size-full [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: svg }} />
          {scanLine && <span aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 h-0.5 rounded-full bg-acid opacity-70 shadow-[0_0_10px_2px_var(--k-accent)] motion-safe:animate-qr-scan motion-reduce:hidden" />}
        </div>
      ) : (
        <Skeleton className="size-40" />
      )}
    </div>
  )
}
