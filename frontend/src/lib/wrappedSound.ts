/**
 * Sounds for Klyro Wrapped, made in the browser with Web Audio (no files to load): a soft pad under the
 * story, a rising pluck for each slide, a short whoosh on every change and a chord at the end. Off with
 * the speaker button; the choice is kept on this device.
 */

const KEY = 'klyro.wrappedSound'
let ctx: AudioContext | null = null
let master: GainNode | null = null
let pad: { stop: () => void } | null = null

export const soundOn = () => localStorage.getItem(KEY) !== 'off'
export const setSoundOn = (on: boolean) => localStorage.setItem(KEY, on ? 'on' : 'off')

/** The audio graph, made on first use and resumed after a tap (browsers start it muted until then). */
export function graph() {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null
  if (!ctx) {
    ctx = new AudioContext()
    master = ctx.createGain()
    master.gain.value = 0.55
    master.connect(ctx.destination)
  }
  // Also 'interrupted' on iPhones, after a call or a switch to another app.
  if (ctx.state !== 'running') ctx.resume().catch(() => {})
  return { ctx, out: master! }
}

/** One note with a quick attack and a soft tail. */
export function note(freq: number, at: number, dur: number, type: OscillatorType, vol: number) {
  const g = graph()
  if (!g) return
  const o = g.ctx.createOscillator()
  const v = g.ctx.createGain()
  o.type = type
  o.frequency.value = freq
  v.gain.setValueAtTime(0.0001, at)
  v.gain.exponentialRampToValueAtTime(vol, at + 0.012)
  v.gain.exponentialRampToValueAtTime(0.0001, at + dur)
  o.connect(v).connect(g.out)
  o.start(at)
  o.stop(at + dur + 0.05)
}

// C major pentatonic, rising a step each slide.
const STEPS = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24]
const C4 = 261.63
export const hz = (semis: number) => C4 * 2 ** (semis / 12)

export const sound = {
  /** Wakes audio inside a tap, so later sounds may play. */
  unlock() {
    if (soundOn()) graph()
  },
  slide(i: number) {
    if (!soundOn()) return
    const g = graph()
    if (!g) return
    const t = g.ctx.currentTime + 0.02
    const f = hz(STEPS[i % STEPS.length])
    note(f, t, 0.9, 'sine', 0.22)
    note(f * 2, t, 0.45, 'triangle', 0.06)
    this.whoosh()
  },
  whoosh() {
    if (!soundOn()) return
    const g = graph()
    if (!g) return
    const { ctx: c, out } = g
    const len = Math.floor(c.sampleRate * 0.35)
    const buf = c.createBuffer(1, len, c.sampleRate)
    const d = buf.getChannelData(0)
    for (let n = 0; n < len; n++) d[n] = (Math.random() * 2 - 1) * (1 - n / len)
    const src = c.createBufferSource()
    src.buffer = buf
    const bp = c.createBiquadFilter()
    bp.type = 'bandpass'
    bp.Q.value = 1.2
    const t = c.currentTime
    bp.frequency.setValueAtTime(500, t)
    bp.frequency.exponentialRampToValueAtTime(2600, t + 0.3)
    const v = c.createGain()
    v.gain.setValueAtTime(0.0001, t)
    v.gain.exponentialRampToValueAtTime(0.07, t + 0.06)
    v.gain.exponentialRampToValueAtTime(0.0001, t + 0.34)
    src.connect(bp).connect(v).connect(out)
    src.start(t)
  },
  finale() {
    if (!soundOn()) return
    const g = graph()
    if (!g) return
    const t = g.ctx.currentTime + 0.02
    ;[0, 4, 7, 12, 16].forEach((s, k) => note(hz(s), t + k * 0.09, 1.6, 'sine', 0.16))
  },
  /** A quiet two-note pad under the whole story. */
  startPad() {
    if (!soundOn() || pad) return
    const g = graph()
    if (!g) return
    const { ctx: c, out } = g
    const lp = c.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 700
    const v = c.createGain()
    v.gain.setValueAtTime(0.0001, c.currentTime)
    v.gain.exponentialRampToValueAtTime(0.035, c.currentTime + 1.5)
    lp.connect(v).connect(out)
    const oscs = [hz(-12), hz(-12) * 1.004, hz(-5), hz(-5) * 0.997].map((f) => {
      const o = c.createOscillator()
      o.type = 'sawtooth'
      o.frequency.value = f
      o.connect(lp)
      o.start()
      return o
    })
    pad = {
      stop() {
        const t = c.currentTime
        v.gain.cancelScheduledValues(t)
        v.gain.setValueAtTime(Math.max(v.gain.value, 0.0001), t)
        v.gain.exponentialRampToValueAtTime(0.0001, t + 0.6)
        oscs.forEach((o) => o.stop(t + 0.7))
      },
    }
  },
  stopPad() {
    pad?.stop()
    pad = null
  },
}
