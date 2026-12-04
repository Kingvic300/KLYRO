/**
 * Camera QR scanner. Uses the browser's BarcodeDetector where it exists (Chrome, Edge, Android)
 * and decodes frames with jsQR everywhere else (Safari on iPhone, Firefox). Falls back to a photo.
 */
import { haptic } from '../lib/haptic'
import { useEffect, useRef, useState } from 'react'
import { Camera, ImageUp } from 'lucide-react'
import { Button } from './ui'
import { ErrorToast } from './Toast'

type Detector = { detect: (src: CanvasImageSource | ImageBitmap) => Promise<{ rawValue: string }[]> }
const getDetector = (): Detector | null => {
  const D = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector
  return D ? new D({ formats: ['qr_code'] }) : null
}
/** Every browser with a camera can scan now (jsQR covers the rest). */
export const scannerSupported = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/** Reads a QR code from a video frame or an image, with whichever decoder this browser has. */
async function decode(src: HTMLVideoElement | ImageBitmap, detector: Detector | null, canvas: HTMLCanvasElement): Promise<string | null> {
  if (detector) {
    const codes = await detector.detect(src).catch(() => [])
    return codes[0]?.rawValue ?? null
  }
  const w = src instanceof HTMLVideoElement ? src.videoWidth : src.width
  const h = src instanceof HTMLVideoElement ? src.videoHeight : src.height
  if (!w || !h) return null
  // Scale large frames down: faster, and QR codes on a screen decode fine at ~800px.
  const s = Math.min(1, 800 / Math.max(w, h))
  canvas.width = Math.round(w * s)
  canvas.height = Math.round(h * s)
  const g = canvas.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  g.drawImage(src, 0, 0, canvas.width, canvas.height)
  const img = g.getImageData(0, 0, canvas.width, canvas.height)
  const { default: jsQR } = await import('jsqr')
  return jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })?.data ?? null
}

export function QrScanner({ onResult, auto = false }: { onResult: (text: string) => void; auto?: boolean }) {
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [on, setOn] = useState(auto)
  const [error, setError] = useState('')
  const detector = useRef(getDetector())
  const [supported] = useState(scannerSupported)
  const pad = () => (canvas.current ??= document.createElement('canvas'))

  useEffect(() => {
    if (!on) return
    let stream: MediaStream | null = null
    let stop = false
    ;(async () => {
      try {
        const got = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        // Closed or restarted while the camera was starting: release it and let the newer start win.
        if (stop || !video.current) return got.getTracks().forEach((t) => t.stop())
        stream = got
        video.current.srcObject = stream
        await video.current.play()
        while (!stop) {
          const text = await decode(video.current, detector.current, pad()).catch(() => null)
          if (text) {
            haptic('success')
            onResult(text)
            setOn(false)
            return
          }
          await new Promise((r) => setTimeout(r, 250))
        }
      } catch {
        if (stop) return // interrupted by a restart, not a camera problem
        setError('Camera not available. Allow camera access, or upload a photo of the code.')
        setOn(false)
      }
    })()
    return () => {
      stop = true
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [on, onResult])

  if (!supported) return <p className="text-xs text-dim">This browser can't use the camera. Paste the address or link instead.</p>
  return (
    <div className="space-y-2">
      {on ? (
        <div className="relative mx-auto aspect-square w-full max-w-[min(100%,55dvh)] overflow-hidden rounded-2xl bg-black">
          <video ref={video} className="size-full object-cover" muted playsInline />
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
          <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border border-line-strong px-4 text-sm hover:border-line-strong">
            <ImageUp className="size-4" /> Photo
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                if (!f) return
                const text = await decode(await createImageBitmap(f), detector.current, pad()).catch(() => null)
                if (text) (haptic('success'), onResult(text))
                else setError('No QR code found in that photo.')
              }}
            />
          </label>
        </div>
      )}
      <ErrorToast message={error} title="Scanner" />
    </div>
  )
}
