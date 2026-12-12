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
type DetectorClass = { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> }
/** The browser's own QR reader, only when it really reads QR codes (some builds ship the API without it). */
async function getDetector(): Promise<Detector | null> {
  const D = (globalThis as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector
  if (!D) return null
  try {
    if (D.getSupportedFormats && !(await D.getSupportedFormats()).includes('qr_code')) return null
    return new D({ formats: ['qr_code'] })
  } catch {
    return null
  }
}
type JsQr = typeof import('jsqr').default
let jsqr: Promise<JsQr> | null = null
/** Loads jsQR once, ahead of the first frame. */
const loadJsQr = () => (jsqr ??= import('jsqr').then((m) => m.default))
/** Every browser with a camera can scan now (jsQR covers the rest). */
export const scannerSupported = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/**
 * Reads a QR code from a video frame or an image, with whichever decoder this browser has.
 * With jsQR, `pass` picks the work for this frame so each one stays quick: most frames read only the
 * square the camera view shows (where people aim), every third reads the whole frame, and every
 * fifth also tries light-on-dark codes.
 */
async function decode(src: HTMLVideoElement | ImageBitmap, detector: Detector | null, canvas: HTMLCanvasElement, pass = 0): Promise<string | null> {
  if (detector) {
    const codes = await detector.detect(src)
    return codes[0]?.rawValue ?? null
  }
  const w = src instanceof HTMLVideoElement ? src.videoWidth : src.width
  const h = src instanceof HTMLVideoElement ? src.videoHeight : src.height
  if (!w || !h) return null
  const whole = !(src instanceof HTMLVideoElement) || pass % 3 === 2
  // The visible square (the view is object-cover in a square), or the whole frame.
  const side = Math.min(w, h)
  const [sx, sy, sw, sh] = whole ? [0, 0, w, h] : [(w - side) / 2, (h - side) / 2, side, side]
  // Scale down: QR codes decode fine at ~640px, and fewer pixels is much faster.
  const k = Math.min(1, (whole ? 800 : 640) / Math.max(sw, sh))
  canvas.width = Math.round(sw * k)
  canvas.height = Math.round(sh * k)
  const g = canvas.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  g.drawImage(src, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
  const img = g.getImageData(0, 0, canvas.width, canvas.height)
  const jsQR = await loadJsQr()
  const inversion = !(src instanceof HTMLVideoElement) ? 'attemptBoth' : pass % 5 === 4 ? 'onlyInvert' : 'dontInvert'
  return jsQR(img.data, img.width, img.height, { inversionAttempts: inversion })?.data ?? null
}

/** Runs `f` on the next camera frame (or animation frame), so decoding keeps pace with the video. */
const nextFrame = (v: HTMLVideoElement) =>
  new Promise<void>((r) => {
    const rv = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback
    if (rv) rv.call(v, () => r())
    else requestAnimationFrame(() => r())
  })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/**
 * The camera, retried: a phone often refuses a camera that was released a moment ago (the scanner
 * just closed, or another tab let go) with NotReadableError or AbortError. Too strict a request on
 * an old camera falls back to any camera.
 */
async function openCamera(isStopped: () => boolean): Promise<MediaStream> {
  const wanted: MediaStreamConstraints = { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } }
  for (let i = 0; ; i++) {
    try {
      return await navigator.mediaDevices.getUserMedia(i >= 2 ? { video: true } : wanted)
    } catch (e) {
      const name = (e as DOMException).name
      if (name === 'NotAllowedError' || name === 'SecurityError' || i >= 3 || isStopped()) throw e
      await sleep(250 * (i + 1))
    }
  }
}

/** `quiet`: something is already typed, so scanning is the secondary action and the form's own button leads. */
export function QrScanner({ onResult, auto = false, quiet = false }: { onResult: (text: string) => void; auto?: boolean; quiet?: boolean }) {
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [on, setOn] = useState(auto)
  const [error, setError] = useState('')
  const detector = useRef<Promise<Detector | null> | null>(null)
  const getDecoder = () => (detector.current ??= getDetector())
  const [supported] = useState(scannerSupported)
  const pad = () => (canvas.current ??= document.createElement('canvas'))
  // The latest handler, without restarting the camera when the parent re-renders with a new one.
  const result = useRef(onResult)
  result.current = onResult

  useEffect(() => {
    if (!on) return
    let stream: MediaStream | null = null
    let stop = false
    ;(async () => {
      try {
        const ready = getDecoder().then((d) => (d ? d : (loadJsQr(), null))) // load the decoder while the camera starts
        const got = await openCamera(() => stop)
        // Closed or restarted while the camera was starting: release it and let the newer start win.
        if (stop || !video.current) return got.getTracks().forEach((t) => t.stop())
        stream = got
        // Keep focusing where the camera points, where the phone allows it.
        const track = got.getVideoTracks()[0]
        const caps = (track?.getCapabilities?.() ?? {}) as { focusMode?: string[] }
        if (caps.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {})
        video.current.srcObject = stream
        // play() is interrupted (AbortError) when the video is re-attached; the stream still plays.
        await video.current.play().catch((e: DOMException) => {
          if (e.name !== 'AbortError') throw e
        })
        let d = await ready
        let detectorFails = 0
        // One frame at a time, as fast as the decoder allows: no fixed wait between tries.
        for (let pass = 0; !stop; pass++) {
          await nextFrame(video.current)
          if (stop) return
          if (!video.current) return
          const text = await decode(video.current, d, pad(), pass).catch(() => {
            // Some builds ship a BarcodeDetector that throws on every frame: read with jsQR instead.
            if (d && ++detectorFails >= 5) (d = null), loadJsQr()
            return null
          })
          if (text) {
            haptic('success')
            result.current(text)
            setOn(false)
            return
          }
        }
      } catch (e) {
        if (stop) return // interrupted by a restart, not a camera problem
        const name = (e as DOMException).name
        setError(
          name === 'NotAllowedError' || name === 'SecurityError'
            ? 'Camera access is blocked. Allow the camera for this site in your browser settings, or upload a photo of the code.'
            : name === 'NotFoundError'
              ? 'No camera found. Upload a photo of the code instead.'
              : 'The camera is busy or did not start. Close other apps using it and tap Scan QR again, or upload a photo.',
        )
        setOn(false)
      }
    })()
    return () => {
      stop = true
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [on])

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
          <Button variant={quiet ? undefined : 'primary'} className="flex-1" onClick={() => (setError(''), setOn(true))}>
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
                const bmp = await createImageBitmap(f).catch(() => null)
                const text = bmp && (await decode(bmp, await getDecoder(), pad()).catch(() => decode(bmp, null, pad()).catch(() => null)))
                e.target.value = '' // the same photo again still fires a change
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
