/** Unlocking: the PIN pad, this device's fingerprint or face, or a phone. */
import { useCallback, useEffect, useState } from 'react'
import { haptic } from '../../lib/haptic'
import { AnimatePresence, motion, useAnimationControls, useReducedMotion, type Variants } from 'motion/react'
import { Delete, Fingerprint, LogOut } from 'lucide-react'
import { toast } from '../../components/Toast'
import { cx, ease } from '../../components/ui'
import { enc } from '../../lib/bytes'
import { MIN_PIN, capabilities, explainPasskeyError, isPhone, pinWaitSeconds, signWithPasskey, unlockBrowserKey, verifyAssertion } from '../../lib/passkey'
import { PhoneHandoff } from '../../components/PhoneHandoff'
import { markUnlocked, signOut, useStore, wasAutoLocked } from '../../lib/store'
import { UNLOCK_PIN_DIGITS, checkUnlockPin, hasUnlockPin } from '../../lib/unlockPin'
import { relayReady, serverSignIn } from '../../lib/backend'
import { myAddress, signInFresh, StellarError } from '../../lib/stellar'
import { Spin } from '../../components/Spin'

/** The Klyro keyhole whose eye stays shut while the wallet is locked. */
function SleepingKeyhole({ open, busy, progress = 0 }: { open: boolean; busy: boolean; progress?: number }) {
  return (
    <svg viewBox="0 0 32 32" className="size-28 [@media(max-height:820px)]:size-20" aria-hidden>
      <circle cx="16" cy="12" r="10" fill="var(--k-fg)" />
      <path d="M11.6 19.5 9.7 27.6A1.9 1.9 0 0 0 11.55 30h8.9a1.9 1.9 0 0 0 1.85-2.4l-1.9-8.1Z" fill="var(--k-fg)" />
      <motion.g style={{ originX: 0.5, originY: 0.5 }} animate={{ scaleY: open ? 1 : busy ? 0.45 : 0.06 + progress * 0.3 }} transition={{ type: 'spring', stiffness: 380, damping: 20 }}>
        <path d="M9.4 12C13 7.6 19 7.6 22.6 12 19 16.4 13 16.4 9.4 12Z" fill="var(--k-accent)" />
        <circle cx="16" cy="12" r="2.3" fill="var(--k-on-accent)" />
      </motion.g>
      <motion.g initial={false} animate={{ opacity: open || busy || progress > 0.5 ? 0 : 1 }} transition={{ duration: 0.15 }} stroke="var(--k-accent)" strokeWidth="1.2" strokeLinecap="round" fill="none">
        <path d="M10 12.2C13.2 15 18.8 15 22 12.2" />
        <path d="M12.6 14.2 12 15.4M16 14.9V16.2M19.4 14.2 20 15.4" />
      </motion.g>
    </svg>
  )
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'] as const

/** The entrance: each block rises in turn; boxes and keys cascade inside their own groups. */
const stage: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.08, delayChildren: 0.05 } } }
const rise: Variants = { hidden: { opacity: 0, y: 14, filter: 'blur(6px)' }, show: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.55, ease } } }
const pop: Variants = { hidden: { opacity: 0, scale: 0.6, y: 8 }, show: { opacity: 1, scale: 1, y: 0, transition: { type: 'spring', stiffness: 420, damping: 24 } } }
const group = (gap: number): Variants => ({ hidden: {}, show: { transition: { staggerChildren: gap } } })

/** One digit key: springs on press and sends a ripple out from the tap. */
function Key({ k, onPress, disabled }: { k: string; onPress: () => void; disabled: boolean }) {
  const [ripples, setRipples] = useState<{ id: number; x: number; y: number }[]>([])
  const del = k === 'del'
  return (
    <motion.button
      variants={pop}
      whileHover={disabled ? undefined : { y: -2 }}
      whileTap={{ scale: 0.88 }}
      onPointerDown={(e) => {
        if (disabled || del) return
        const r = e.currentTarget.getBoundingClientRect()
        const id = performance.now()
        setRipples((x) => [...x, { id, x: e.clientX - r.left, y: e.clientY - r.top }])
      }}
      onClick={onPress}
      disabled={disabled}
      aria-label={del ? 'Delete digit' : k}
      className={cx(
        'relative grid h-16 [@media(max-height:820px)]:h-12 place-items-center overflow-hidden rounded-full font-display text-2xl font-semibold transition-colors disabled:opacity-40',
        del ? 'text-dim hover:text-fg' : 'border border-line bg-panel shadow-[var(--k-shadow)] hover:border-line-strong',
      )}
    >
      {ripples.map((r) => (
        <motion.span
          key={r.id}
          initial={{ scale: 0, opacity: 0.45 }}
          animate={{ scale: 4, opacity: 0 }}
          transition={{ duration: 0.55, ease: 'easeOut' }}
          onAnimationComplete={() => setRipples((x) => x.filter((y) => y.id !== r.id))}
          className="pointer-events-none absolute size-12 rounded-full bg-acid"
          style={{ left: r.x - 24, top: r.y - 24 }}
        />
      ))}
      <span className="relative">{del ? <Delete className="size-6" strokeWidth={1.6} /> : k}</span>
    </motion.button>
  )
}

/** `place`: what opens after unlocking. `inside`: shown in part of a page instead of filling the screen. `onChange`: how much of the PIN is typed (0 to 1), and whether it opened. */
export default function LockScreen({ place = 'wallet', inside, onChange }: { place?: string; inside?: boolean; onChange?: (now: { progress: number; open: boolean }) => void }) {
  const account = useStore((s) => s.account)!
  const minutes = useStore((s) => s.sessionMinutes)
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [ok, setOk] = useState(false)
  const [err, setErr] = useState('')
  // A wrong PIN or failed unlock buzzes once.
  useEffect(() => {
    if (err) haptic('warn')
  }, [err])
  const [wait, setWait] = useState(pinWaitSeconds())
  const calm = useReducedMotion()
  // Set once the tick has shown: the whole screen zooms away into the wallet.
  const [leaving, setLeaving] = useState(false)
  const shake = useAnimationControls()
  const browserKey = account.passkey.kind === 'browser'
  // After an automatic lock, a device that already signed in with its passkey may reopen with the unlock PIN.
  const quickPin = !browserKey && hasUnlockPin(account.passkey.credentialId) && wasAutoLocked()
  const [usePinNow, setUsePinNow] = useState(quickPin)
  const usesPin = browserKey || usePinNow
  const digits = browserKey ? MIN_PIN : UNLOCK_PIN_DIGITS
  // No Face ID, fingerprint or Windows Hello here (Firefox on Linux, many desktops): the passkey is
  // on the phone, so unlock by approving from the phone instead.
  const [onPhone, setOnPhone] = useState(!isPhone())
  useEffect(() => {
    if (!usesPin) capabilities().then((c) => setOnPhone(!isPhone() || !c.webauthn || !c.platform), () => {})
  }, [usesPin])

  useEffect(() => onChange?.({ progress: usesPin ? pin.length / digits : 0, open: ok }), [onChange, usesPin, pin.length, digits, ok])

  useEffect(() => {
    if (!wait) return
    const t = setInterval(() => setWait(pinWaitSeconds()), 1000)
    return () => clearInterval(t)
  }, [wait])

  /** Shows the tick at once; opens the wallet after a short beat and once `pending` (a sign-in) settles. */
  const succeed = (pending?: Promise<unknown>) => {
    setOk(true)
    Promise.all([new Promise((r) => setTimeout(r, calm ? 300 : 650)), pending?.catch(() => {})]).then(() => {
      if (calm) return markUnlocked()
      setLeaving(true)
      setTimeout(markUnlocked, 320)
    })
  }

  const fail = useCallback(
    (e: unknown) => {
      const x = explainPasskeyError(e)
      setErr(x.body ?? x.title)
      setWait(pinWaitSeconds())
      setPin('')
      if (!calm) shake.start({ x: [0, -14, 12, -8, 6, 0], transition: { duration: 0.45 } })
      toast.error(x.title, x.body)
    },
    [shake, usesPin],
  )

  const tryPin = useCallback(
    async (value: string) => {
      setBusy(true)
      setErr('')
      try {
        if (browserKey) {
          const key = await unlockBrowserKey(account.passkey, value)
          // Best effort: also sign in to the server with the key just unwrapped (no second PIN derivation),
          // while the tick shows.
          return succeed(relayReady().then((r) => (r ? serverSignIn(account.passkey, value, key) : undefined)))
        } else if (!(await checkUnlockPin(account.passkey.credentialId, value))) throw new Error('No unlock PIN is set on this device.')
        succeed()
      } catch (e) {
        fail(e)
      } finally {
        setBusy(false)
      }
    },
    [account.passkey, fail, browserKey],
  )

  async function tryPasskey() {
    setBusy(true)
    try {
      // Wallet on Stellar: the one unlock prompt signs the Stellar server's challenge, so private
      // routes (history, requests, settings) don't ask for the passkey again right after.
      const stellarDone =
        !!myAddress() &&
        (await signInFresh().then(
          () => true,
          (e) => {
            // Server down or not configured: unlock on this device below. Anything else (cancelled, refused) fails.
            if (e instanceof StellarError && e.status >= 500) return false
            throw e
          },
        ))
      if (stellarDone) {
        /* signed in and verified by the server */
      } else if (await relayReady()) {
        // The same single prompt signs the server's challenge, so unlocking also signs in.
        await serverSignIn(account.passkey)
      } else {
        const a = await signWithPasskey(account.passkey, enc.encode(`klyro:unlock:${crypto.randomUUID()}`))
        const checks = await verifyAssertion(account.passkey, a)
        if (!checks.every((c) => c.ok)) throw new Error('The fingerprint or face sign-in response did not verify.')
      }
      succeed()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const press = useCallback(
    (k: string) => {
      if (busy || ok || wait) return
      if (k === 'del') return setPin((p) => p.slice(0, -1))
      setErr('')
      setPin((p) => (p + k).slice(0, digits))
    },
    [busy, ok, wait],
  )

  // Submit once, when the fourth digit lands (outside the state updater, which React may run twice).
  useEffect(() => {
    if (pin.length !== digits || busy || ok) return
    const t = setTimeout(() => tryPin(pin), 30)
    return () => clearTimeout(t)
  }, [pin, busy, ok, tryPin])

  useEffect(() => {
    if (!usesPin) return
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') press('del')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [press, usesPin])

  return (
    <div className={cx('relative grid w-full place-items-center', !inside && 'min-h-dvh overflow-hidden px-5 py-10')}>
      <motion.div
        variants={stage}
        initial={calm ? false : 'hidden'}
        animate={leaving ? { opacity: 0, scale: 1.06, filter: 'blur(8px)', transition: { duration: 0.32, ease } } : 'show'}
        className={cx('relative flex w-full flex-col items-center text-center', onPhone ? 'max-w-md' : 'max-w-[340px]')}
      >
        <motion.div variants={{ hidden: { opacity: 0, y: -24, scale: 0.85 }, show: { opacity: 1, y: 0, scale: 1, transition: { type: 'spring', stiffness: 260, damping: 18 } } }} className="relative">
          {/* The glow breathes while locked, flares with each digit, turns mint on unlock. */}
          <motion.div
            key={pin.length}
            initial={calm || !pin.length ? false : { scale: 1.25, opacity: 1 }}
            animate={calm ? undefined : { scale: [1, 1.12, 1], opacity: [0.75, 1, 0.75] }}
            transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
            className={cx('absolute inset-2 rounded-full blur-2xl transition-colors duration-500', ok ? 'bg-mint/45' : err ? 'bg-bad/30' : 'bg-acid/30')}
          />
          <motion.div
            className="relative"
            animate={calm ? undefined : ok ? { scale: [1, 1.14, 1], y: 0, rotate: 0 } : err ? { rotate: [0, -6, 5, -3, 0] } : { y: [0, -4, 0] }}
            transition={ok ? { duration: 0.5 } : err ? { duration: 0.45 } : { duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
          >
            <SleepingKeyhole open={ok} busy={busy} progress={usesPin ? pin.length / digits : 0} />
          </motion.div>
        </motion.div>

        <motion.div variants={rise} className="mt-6 [@media(max-height:820px)]:mt-3 grid">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.h1 key={ok ? 'ok' : 'name'} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.3, ease }} className="font-display text-3xl font-semibold tracking-tight">
              {ok ? 'Welcome back' : account.passkey.label}
            </motion.h1>
          </AnimatePresence>
        </motion.div>
        <motion.p variants={rise} className="mt-1.5 text-dim">{ok ? `Opening your ${place}…` : usesPin ? `Enter your ${digits}-digit PIN` : onPhone ? 'Unlock from your phone' : `Confirm it’s you to open your ${place}`}</motion.p>

        {usesPin ? (
          <>
            <motion.div variants={group(0.05)} className="mt-8 [@media(max-height:820px)]:mt-5">
            <motion.div animate={shake} className="flex gap-3" role="status" aria-label={`${pin.length} of ${digits} digits entered`}>
              {Array.from({ length: digits }).map((_, i) => {
                const filled = i < pin.length || ok
                const current = !ok && !busy && i === pin.length
                return (
                  <motion.span key={i} variants={pop} className="block">
                  <motion.span
                    // Unlock: a mint wave left to right. Wrong PIN: every box flashes.
                    animate={ok && !calm ? { scale: [1, 1.15, 1], transition: { delay: i * 0.05, duration: 0.35 } } : err && !calm ? { scale: [1, 0.92, 1], transition: { duration: 0.3 } } : current && !calm ? { scale: 1.06 } : { scale: 1 }}
                    className={cx(
                      digits > 4 ? 'grid size-11 place-items-center rounded-xl border-2 transition-colors duration-200' : 'grid size-14 place-items-center rounded-2xl border-2 transition-colors duration-200',
                      ok ? 'border-mint bg-mint/12' : err ? 'border-bad/60' : filled ? 'border-fg' : i === pin.length ? 'border-acid-ink' : 'border-line-strong',
                    )}
                  >
                    <AnimatePresence mode="popLayout">
                      {filled ? (
                        <motion.span
                          key="dot"
                          initial={{ scale: 0, y: 6 }}
                          animate={{ scale: 1, y: 0 }}
                          exit={{ scale: 0, opacity: 0 }}
                          transition={{ type: 'spring', stiffness: 600, damping: 22 }}
                          className={cx('size-3.5 rounded-full transition-colors', ok ? 'bg-mint' : 'bg-fg')}
                        />
                      ) : current && !calm ? (
                        <motion.span key="caret" className="h-5 w-0.5 rounded-full bg-acid-ink" animate={{ opacity: [1, 0, 1] }} transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }} />
                      ) : null}
                    </AnimatePresence>
                  </motion.span>
                  </motion.span>
                )
              })}
            </motion.div>
            </motion.div>

            <motion.p variants={rise} className="mt-4 [@media(max-height:820px)]:mt-2 h-5 text-sm text-dim">
              {busy ? (
                <span className="inline-flex items-center gap-2 text-dim">
                  <Spin className="size-4" /> Checking
                </span>
              ) : wait ? (
                `Too many tries. Wait ${wait < 60 ? `${wait}s` : `${Math.ceil(wait / 60)} min`}.`
              ) : null}
            </motion.p>

            <motion.div variants={group(0.035)} className="mt-6 [@media(max-height:820px)]:mt-3 grid w-full grid-cols-3 gap-3 [@media(max-height:820px)]:gap-2">
              {KEYS.map((k, i) => (k === '' ? <span key={i} /> : <Key key={k} k={k} onPress={() => press(k)} disabled={busy || ok || !!wait} />))}
            </motion.div>
          </>
        ) : onPhone ? (
          <motion.div variants={rise} className="mt-8 w-full">
            <PhoneHandoff compact steps={['Scan the code with your phone camera', 'Open Klyro and confirm with Face ID or your fingerprint', 'Tap Approve on your phone: this browser unlocks by itself']} />
          </motion.div>
        ) : (
          <motion.button
            variants={rise}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.97 }}
            onClick={tryPasskey}
            disabled={busy || ok}
            className="mt-10 flex h-14 w-full items-center justify-center gap-3 rounded-full bg-acid text-lg font-semibold text-on-acid disabled:opacity-60"
          >
            {busy ? <Spin className="size-5" /> : <Fingerprint className="size-6" strokeWidth={1.8} />}
            Unlock with fingerprint or face
          </motion.button>
        )}

        {quickPin && (
          <motion.button variants={rise} onClick={() => (setUsePinNow(!usePinNow), setPin(''), setErr(''))} className="mt-6 [@media(max-height:820px)]:mt-4 text-sm font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg">
            {usePinNow ? (onPhone ? 'Use your phone instead' : 'Use your fingerprint or face instead') : 'Use your unlock PIN'}
          </motion.button>
        )}
        <motion.button variants={rise} onClick={signOut} className="group mt-8 [@media(max-height:820px)]:mt-4 flex items-center gap-1.5 text-sm text-dim hover:text-fg">
          <LogOut className="size-4 transition-transform group-hover:translate-x-0.5" /> Use a different wallet
        </motion.button>
        <motion.p variants={rise} className="mt-6 [@media(max-height:820px)]:mt-3 text-xs text-faint">Klyro locks when you close the browser and after {minutes >= 60 ? `${minutes / 60} hour${minutes > 60 ? 's' : ''}` : `${minutes} minutes`}.</motion.p>
      </motion.div>
    </div>
  )
}
