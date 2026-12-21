/**
 * Camera QR scanner. Uses the browser's BarcodeDetector where it exists (Chrome, Edge, Android)
 * and decodes frames with jsQR everywhere else (Safari on iPhone, Firefox). Falls back to a photo.
 */
import { haptic } from '../lib/haptic'
import { useEffect, useRef, useState } from 'react'
import { Camera, CameraOff, Flashlight, FlashlightOff, ImageUp, X } from 'lucide-react'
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

/** Rounded corner marks around the scan window; they turn the accent colour once a code is read. */
function Viewfinder({ live, found }: { live: boolean; found: boolean }) {
  const corner = `absolute size-8 transition-colors duration-200 ${found ? 'border-acid' : 'border-white'}`
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
      {/* The shadow dims everything outside the window. */}
      <div
        className={`relative aspect-square w-[min(68%,17rem)] rounded-[26px] shadow-[0_0_0_100vmax_rgb(0_0_0/0.55)] transition-transform duration-200 ${found ? 'scale-95' : ''}`}
      >
        <span className={`${corner} top-0 left-0 rounded-tl-[26px] border-t-[3px] border-l-[3px]`} />
        <span className={`${corner} top-0 right-0 rounded-tr-[26px] border-t-[3px] border-r-[3px]`} />
        <span className={`${corner} bottom-0 left-0 rounded-bl-[26px] border-b-[3px] border-l-[3px]`} />
        <span className={`${corner} right-0 bottom-0 rounded-br-[26px] border-r-[3px] border-b-[3px]`} />
        {live && !found && <span className="absolute inset-x-5 top-1/2 h-0.5 rounded-full bg-white/60 motion-safe:animate-qr-scan motion-reduce:hidden" />}
      </div>
    </div>
  )
}

/** A round control on top of the camera picture. */
function CamButton({ label, onClick, children, active }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={`grid size-12 place-items-center rounded-full backdrop-blur-md transition-[background-color,transform] active:scale-95 ${active ? 'bg-white text-black' : 'bg-white/15 text-white hover:bg-white/25'}`}
    >
      {children}
    </button>
  )
}

/**
 * `quiet`: something is already typed, so scanning is the secondary action and the form's own button leads.
 * `full`: fills its parent (the scan sheet), shows its own retry screen, and stays on after a read, since the sheet closes itself.
 */
export function QrScanner({
  onResult,
  auto = false,
  quiet = false,
  full = false,
}: {
  onResult: (text: string) => void
  auto?: boolean
  quiet?: boolean
  full?: boolean
}) {
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const track = useRef<MediaStreamTrack | null>(null)
  const [on, setOn] = useState(auto)
  const [live, setLive] = useState(false) // the picture is showing
  const [found, setFound] = useState(false)
  const [torch, setTorch] = useState<boolean | null>(null) // null: this camera has no light
  const [error, setError] = useState('')
  const detector = useRef<Promise<Detector | null> | null>(null)
  const getDecoder = () => (detector.current ??= getDetector())
  const [supported] = useState(scannerSupported)
  const pad = () => (canvas.current ??= document.createElement('canvas'))
  // The latest handler, without restarting the camera when the parent re-renders with a new one.
  const result = useRef(onResult)
  result.current = onResult
  const start = () => (setError(''), setFound(false), setOn(true))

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
        const t = got.getVideoTracks()[0]
        track.current = t ?? null
        const caps = (t?.getCapabilities?.() ?? {}) as { focusMode?: string[]; torch?: boolean }
        if (caps.focusMode?.includes('continuous')) t.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {})
        setTorch(caps.torch ? false : null)
        video.current.srcObject = stream
        // play() is interrupted (AbortError) when the video is re-attached; the stream still plays.
        await video.current.play().catch((e: DOMException) => {
          if (e.name !== 'AbortError') throw e
        })
        setLive(true)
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
            setFound(true)
            await sleep(220) // let the frame show the read before moving on
            if (stop) return
            result.current(text)
            if (!full) setOn(false)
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
              : 'The camera is busy or did not start. Close other apps using it and try again, or upload a photo.',
        )
        setOn(false)
      }
    })()
    return () => {
      stop = true
      stream?.getTracks().forEach((t) => t.stop())
      track.current = null
      setLive(false)
      setTorch(null)
    }
  }, [on, full])

  const flip = () => {
    const t = track.current
    if (!t || torch === null) return
    const next = !torch
    t.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] })
      .then(() => setTorch(next))
      .catch(() => setTorch(null))
  }
  const pick = () => file.current?.click()

  const photoInput = (
    <input
      ref={file}
      type="file"
      accept="image/*"
      className="hidden"
      onChange={async (e) => {
        const f = e.target.files?.[0]
        if (!f) return
        const bmp = await createImageBitmap(f).catch(() => null)
        const text = bmp && (await decode(bmp, await getDecoder(), pad()).catch(() => decode(bmp, null, pad()).catch(() => null)))
        e.target.value = '' // the same photo again still fires a change
        if (text) (haptic('success'), setFound(true), onResult(text))
        else setError('No QR code found in that photo. Try one where the code is sharp and fills more of the picture.')
      }}
    />
  )

  if (!supported) return <p className="text-xs text-dim">This browser can't use the camera. Paste the address or link instead.</p>

  // The camera picture, with the window, a hint and the controls on top of it.
  const camera = (
    <>
      <video ref={video} className={`size-full object-cover transition-opacity duration-300 ${live ? 'opacity-100' : 'opacity-0'}`} muted playsInline />
      <Viewfinder live={live} found={found} />
      <p
        role="status"
        className={`pointer-events-none absolute inset-x-0 text-center text-sm font-medium text-white top-4`}
      >
        {found ? 'Got it' : live ? 'Fit the QR code inside the frame' : 'Starting camera…'}
      </p>
      <div className={`absolute inset-x-0 flex items-center justify-center gap-4 bottom-4`}>
        <CamButton label="Scan a photo instead" onClick={pick}>
          <ImageUp className="size-5" />
        </CamButton>
        {torch !== null && (
          <CamButton label={torch ? 'Turn the light off' : 'Turn the light on'} onClick={flip} active={torch}>
            {torch ? <Flashlight className="size-5" /> : <FlashlightOff className="size-5" />}
          </CamButton>
        )}
        {!full && (
          <CamButton label="Stop the camera" onClick={() => setOn(false)}>
            <X className="size-5" />
          </CamButton>
        )}
      </div>
    </>
  )

  if (full)
    return (
      <div className="relative size-full overflow-hidden bg-black">
        {on ? (
          camera
        ) : (
          <div className="grid size-full place-items-center p-8 text-center text-white">
            <div className="max-w-xs">
              <span className="mx-auto grid size-14 place-items-center rounded-full bg-white/10">
                <CameraOff className="size-6 text-white/70" />
              </span>
              <p className="mt-4 text-sm leading-relaxed text-white/80">{error || 'The camera is off.'}</p>
              <div className="mt-6 flex flex-col gap-2">
                <Button variant="primary" onClick={start}>
                  <Camera className="size-4" /> Try the camera again
                </Button>
                <button type="button" onClick={pick} className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-white/10 px-5 text-sm font-medium hover:bg-white/20">
                  <ImageUp className="size-4" /> Upload a photo
                </button>
              </div>
            </div>
          </div>
        )}
        {photoInput}
        {on && <ErrorToast message={error} title="Scanner" />}
      </div>
    )

  return (
    <div className="space-y-2">
      {on ? (
        <div className="relative mx-auto aspect-square w-full max-w-[min(100%,55dvh)] overflow-hidden rounded-3xl bg-black">{camera}</div>
      ) : (
        <div className="flex gap-2">
          <Button variant={quiet ? undefined : 'primary'} className="flex-1" onClick={start}>
            <Camera className="size-4" /> Scan QR
          </Button>
          <button type="button" onClick={pick} className="inline-flex h-10 items-center gap-2 rounded-full border border-line-strong px-4 text-sm hover:text-acid-ink">
            <ImageUp className="size-4" /> Photo
          </button>
        </div>
      )}
      {photoInput}
      <ErrorToast message={error} title="Scanner" />
    </div>
  )
}
