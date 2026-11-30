/** Camera QR scanner using the browser's BarcodeDetector (Chrome, Edge, Android). Falls back to a photo of the code. */
import { useEffect, useRef, useState } from 'react'
import { Camera, ImageUp } from 'lucide-react'
import { Button } from './ui'

type Detector = { detect: (src: CanvasImageSource | ImageBitmap) => Promise<{ rawValue: string }[]> }
const getDetector = (): Detector | null => {
  const D = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector
  return D ? new D({ formats: ['qr_code'] }) : null
}
export const scannerSupported = () => !!getDetector()

export function QrScanner({ onResult }: { onResult: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [on, setOn] = useState(false)
  const [error, setError] = useState('')
  const detector = useRef(getDetector())
  const [supported] = useState(() => !!getDetector())

  useEffect(() => {
    if (!on || !detector.current) return
    let stream: MediaStream | null = null
    let stop = false
    ;(async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (!video.current) return
        video.current.srcObject = stream
        await video.current.play()
        while (!stop) {
          const codes = await detector.current!.detect(video.current).catch(() => [])
          if (codes[0]?.rawValue) {
            onResult(codes[0].rawValue)
            setOn(false)
            return
          }
          await new Promise((r) => setTimeout(r, 250))
        }
      } catch {
        setError('Camera not available. Allow camera access, or upload a photo of the code.')
        setOn(false)
      }
    })()
    return () => {
      stop = true
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [on, onResult])

  if (!supported) return <p className="text-xs text-dim">This browser can't scan QR codes. Paste the address or payment link instead.</p>
  return (
    <div className="space-y-2">
      {on ? (
        <div className="relative overflow-hidden rounded-2xl bg-black">
          <video ref={video} className="aspect-square w-full object-cover" muted playsInline />
          <div className="pointer-events-none absolute inset-8 rounded-2xl border-2 border-acid/80" />
          <Button variant="quiet" className="absolute right-2 bottom-2 bg-black/50 text-white" onClick={() => setOn(false)}>
            Stop
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button variant="primary" className="flex-1" onClick={() => (setError(''), setOn(true))}>
            <Camera className="size-4" /> Scan QR
          </Button>
          <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border border-line-strong px-4 text-sm hover:border-acid">
            <ImageUp className="size-4" /> Photo
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                if (!f) return
                const codes = await detector.current!.detect(await createImageBitmap(f)).catch(() => [])
                if (codes[0]) onResult(codes[0].rawValue)
                else setError('No QR code found in that photo.')
              }}
            />
          </label>
        </div>
      )}
      {error && <p className="text-xs text-bad">{error}</p>}
    </div>
  )
}
