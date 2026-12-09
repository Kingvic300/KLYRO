import { useCallback, useEffect, useState } from 'react'
import { haptic } from '../../lib/haptic'
import { AnimatePresence, motion, useAnimationControls } from 'motion/react'
import { Delete, Fingerprint, Loader2, LogOut } from 'lucide-react'
import { toast } from '../../components/Toast'
import { cx, ease } from '../../components/ui'
import { enc } from '../../lib/bytes'
import { MIN_PIN, capabilities, explainPasskeyError, pinWaitSeconds, signWithPasskey, unlockBrowserKey, verifyAssertion } from '../../lib/passkey'
import { PhoneHandoff } from '../../components/PhoneHandoff'
import { markUnlocked, signOut, useStore, wasAutoLocked } from '../../lib/store'
import { UNLOCK_PIN_DIGITS, checkUnlockPin, hasUnlockPin } from '../../lib/unlockPin'
import { relayReady, serverSignIn } from '../../lib/backend'
import { myAddress, signInFresh, StellarError } from '../../lib/stellar'

/** The Klyro keyhole whose eye stays shut while the wallet is locked. */
function SleepingKeyhole({ open, busy }: { open: boolean; busy: boolean }) {
  return (
    <svg viewBox="0 0 32 32" className="size-28" aria-hidden>
      <circle cx="16" cy="12" r="10" fill="var(--k-fg)" />
      <path d="M11.6 19.5 9.7 27.6A1.9 1.9 0 0 0 11.55 30h8.9a1.9 1.9 0 0 0 1.85-2.4l-1.9-8.1Z" fill="var(--k-fg)" />
      <motion.g style={{ originX: '16px', originY: '12px' }} animate={{ scaleY: open ? 1 : busy ? 0.45 : 0.06 }} transition={{ type: 'spring', stiffness: 380, damping: 20 }}>
        <path d="M9.4 12C13 7.6 19 7.6 22.6 12 19 16.4 13 16.4 9.4 12Z" fill="var(--k-accent)" />
        <circle cx="16" cy="12" r="2.3" fill="var(--k-on-accent)" />
      </motion.g>
      <motion.g initial={false} animate={{ opacity: open || busy ? 0 : 1 }} transition={{ duration: 0.15 }} stroke="var(--k-accent)" strokeWidth="1.2" strokeLinecap="round" fill="none">
        <path d="M10 12.2C13.2 15 18.8 15 22 12.2" />
        <path d="M12.6 14.2 12 15.4M16 14.9V16.2M19.4 14.2 20 15.4" />
      </motion.g>
    </svg>
  )
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'] as const

export default function LockScreen() {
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
  const shake = useAnimationControls()
  const browserKey = account.passkey.kind === 'browser'
  // After an automatic lock, a device that already signed in with its passkey may reopen with the unlock PIN.
  const quickPin = !browserKey && hasUnlockPin(account.passkey.credentialId) && wasAutoLocked()
  const [usePinNow, setUsePinNow] = useState(quickPin)
  const usesPin = browserKey || usePinNow
  const digits = browserKey ? MIN_PIN : UNLOCK_PIN_DIGITS
  // No Face ID, fingerprint or Windows Hello here (Firefox on Linux, many desktops): the passkey is
  // on the phone, so unlock by approving from the phone instead.
  const [onPhone, setOnPhone] = useState(false)
  useEffect(() => {
    if (!usesPin) capabilities().then((c) => setOnPhone(!c.webauthn || !c.platform), () => {})
  }, [usesPin])

  useEffect(() => {
    if (!wait) return
    const t = setInterval(() => setWait(pinWaitSeconds()), 1000)
    return () => clearInterval(t)
  }, [wait])

  /** Shows the tick at once; opens the wallet after a short beat and once `pending` (a sign-in) settles. */
  const succeed = (pending?: Promise<unknown>) => {
    setOk(true)
    Promise.all([new Promise((r) => setTimeout(r, 300)), pending?.catch(() => {})]).then(markUnlocked)
  }

  const fail = useCallback(
    (e: unknown) => {
      const x = explainPasskeyError(e)
      setErr(x.body ?? x.title)
      setWait(pinWaitSeconds())
      setPin('')
      shake.start({ x: [0, -14, 12, -8, 6, 0], transition: { duration: 0.45 } })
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
        if (!checks.every((c) => c.ok)) throw new Error('The passkey response did not verify.')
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
    <div className="relative grid min-h-dvh place-items-center overflow-hidden px-5 py-10">
      <div className="grid-field pointer-events-none absolute inset-0 [mask-image:radial-gradient(circle_at_50%_30%,black,transparent_65%)]" />
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease }} className={cx('relative flex w-full flex-col items-center text-center', onPhone ? 'max-w-md' : 'max-w-[340px]')}>
        <motion.div animate={ok ? { scale: [1, 1.12, 1] } : {}} transition={{ duration: 0.5 }} className="relative">
          <div className={cx('absolute inset-2 rounded-full blur-2xl transition-colors duration-500', ok ? 'bg-mint/40' : 'bg-acid/30')} />
          <div className="relative">
            <SleepingKeyhole open={ok} busy={busy} />
          </div>
        </motion.div>

        <h1 className="mt-6 font-display text-3xl font-semibold tracking-tight">
          {ok ? 'Welcome back' : account.passkey.label}
        </h1>
        <p className="mt-1.5 text-dim">{ok ? 'Opening your wallet…' : usesPin ? `Enter your ${digits}-digit PIN` : onPhone ? 'Unlock from your phone' : 'Confirm it’s you to open your wallet'}</p>

        {usesPin ? (
          <>
            <motion.div animate={shake} className="mt-8 flex gap-3" role="status" aria-label={`${pin.length} of ${digits} digits entered`}>
              {Array.from({ length: digits }).map((_, i) => {
                const filled = i < pin.length || ok
                return (
                  <span
                    key={i}
                    className={cx(
                      digits > 4 ? 'grid size-11 place-items-center rounded-xl border-2 transition-colors duration-200' : 'grid size-14 place-items-center rounded-2xl border-2 transition-colors duration-200',
                      ok ? 'border-mint bg-mint/12' : err ? 'border-bad/60' : filled ? 'border-fg' : i === pin.length ? 'border-acid-ink' : 'border-line-strong',
                    )}
                  >
                    <AnimatePresence>
                      {filled && (
                        <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} transition={{ type: 'spring', stiffness: 600, damping: 22 }} className={cx('size-3.5 rounded-full', ok ? 'bg-mint' : 'bg-fg')} />
                      )}
                    </AnimatePresence>
                  </span>
                )
              })}
            </motion.div>

            <p className="mt-4 h-5 text-sm text-dim">
              {busy ? (
                <span className="inline-flex items-center gap-2 text-dim">
                  <Loader2 className="size-4 animate-spin" /> Checking
                </span>
              ) : wait ? (
                `Too many tries. Wait ${wait < 60 ? `${wait}s` : `${Math.ceil(wait / 60)} min`}.`
              ) : null}
            </p>

            <div className="mt-6 grid w-full grid-cols-3 gap-3">
              {KEYS.map((k, i) =>
                k === '' ? (
                  <span key={i} />
                ) : (
                  <motion.button
                    key={k}
                    whileTap={{ scale: 0.9 }}
                    onClick={() => press(k)}
                    disabled={busy || ok || !!wait}
                    aria-label={k === 'del' ? 'Delete digit' : k}
                    className={cx(
                      'grid h-16 place-items-center rounded-full font-display text-2xl font-semibold transition-colors disabled:opacity-40',
                      k === 'del' ? 'text-dim hover:text-fg' : 'border border-line bg-panel shadow-[var(--k-shadow)] hover:border-line-strong active:bg-acid active:text-on-acid',
                    )}
                  >
                    {k === 'del' ? <Delete className="size-6" strokeWidth={1.6} /> : k}
                  </motion.button>
                ),
              )}
            </div>
          </>
        ) : onPhone ? (
          <div className="mt-8 w-full">
            <PhoneHandoff compact steps={['Scan the code with your phone camera', 'Open Klyro and confirm with Face ID or your fingerprint', 'Tap Approve on your phone: this browser unlocks by itself']} />
          </div>
        ) : (
          <motion.button
            whileTap={{ scale: 0.97 }}
            onClick={tryPasskey}
            disabled={busy || ok}
            className="mt-10 flex h-14 w-full items-center justify-center gap-3 rounded-full bg-acid text-lg font-semibold text-on-acid disabled:opacity-60"
          >
            {busy ? <Loader2 className="size-5 animate-spin" /> : <Fingerprint className="size-6" strokeWidth={1.8} />}
            Unlock with passkey
          </motion.button>
        )}

        {quickPin && (
          <button onClick={() => (setUsePinNow(!usePinNow), setPin(''), setErr(''))} className="mt-6 text-sm font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg">
            {usePinNow ? (onPhone ? 'Use your phone instead' : 'Use your passkey instead') : 'Use your unlock PIN'}
          </button>
        )}
        <button onClick={signOut} className="mt-8 flex items-center gap-1.5 text-sm text-dim hover:text-fg">
          <LogOut className="size-4" /> Use a different wallet
        </button>
        <p className="mt-6 text-xs text-faint">Klyro locks when you close the browser and after {minutes >= 60 ? `${minutes / 60} hour${minutes > 60 ? 's' : ''}` : `${minutes} minutes`}.</p>
      </motion.div>
    </div>
  )
}
