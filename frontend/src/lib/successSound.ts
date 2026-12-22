/**
 * The short chime on a success screen (payment sent, swap done, naira landed), made with Web Audio so there
 * is no file to load. Off in Settings; the choice is kept on this device.
 */
import { graph, hz, note } from './wrappedSound'

const KEY = 'klyro.successSound'
/** One success can open two screens in a row: they share one chime. */
const GAP_MS = 1500
/** A chime that could not start by now is dropped, not played late. */
const LATE_MS = 800
let last = -GAP_MS

export const successSoundOn = () => localStorage.getItem(KEY) !== 'off'
export const setSuccessSoundOn = (on: boolean) => localStorage.setItem(KEY, on ? 'on' : 'off')

/** Two rising notes, then a soft one on top. Never throws: a sound must not break a payment screen. */
export function successSound() {
  try {
    const asked = performance.now()
    if (!successSoundOn() || asked - last < GAP_MS) return
    const g = graph()
    if (!g) return
    last = asked
    const play = () => {
      if (performance.now() - asked > LATE_MS) return
      const t = g.ctx.currentTime + 0.02
      note(hz(7), t, 0.35, 'sine', 0.24)
      note(hz(12), t + 0.11, 0.7, 'sine', 0.26)
      note(hz(19), t + 0.22, 0.9, 'triangle', 0.07)
    }
    if (g.ctx.state === 'running') play()
    else g.ctx.resume().then(play, () => {})
  } catch {
    /* no audio here */
  }
}

/** Browsers only allow sound after a tap, and a success arrives seconds later: every tap keeps audio awake. */
export function wakeSuccessSound() {
  const wake = () => {
    try {
      if (successSoundOn()) graph()
    } catch {
      /* no audio here */
    }
  }
  for (const e of ['pointerup', 'keydown']) window.addEventListener(e, wake, { capture: true, passive: true })
}
