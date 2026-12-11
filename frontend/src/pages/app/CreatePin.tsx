/**
 * Right after a new wallet is created: choose the unlock PIN (lib/unlockPin), entered twice. It
 * reopens Klyro when it locks itself; sending money still needs the passkey. It can be skipped and
 * set later in Settings.
 */
import { useState } from 'react'
import { motion } from 'motion/react'
import { KeyRound } from 'lucide-react'
import { PinField } from '../../components/PinField'
import { toast } from '../../components/Toast'
import { Button, ease } from '../../components/ui'
import { UNLOCK_PIN_DIGITS, setUnlockPin } from '../../lib/unlockPin'
import { pinProblem } from '../../lib/walletPin'

const ASK = (credentialId: string) => `klyro.askPin.${credentialId}`

/** Marks a just-created wallet: the app asks for its PIN before anything else. */
export const askForPin = (credentialId: string) => localStorage.setItem(ASK(credentialId), '1')
export const pinAsked = (credentialId: string | undefined) => !!credentialId && localStorage.getItem(ASK(credentialId)) === '1'
const done = (credentialId: string) => localStorage.removeItem(ASK(credentialId))

export default function CreatePin({ credentialId }: { credentialId: string }) {
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const problem = pin.length === UNLOCK_PIN_DIGITS ? pinProblem(pin) : null
  const mismatch = pin2.length === UNLOCK_PIN_DIGITS && pin2 !== pin

  const finish = () => {
    done(credentialId)
    window.dispatchEvent(new Event('klyro:pin-asked'))
  }
  const save = async () => {
    setBusy(true)
    try {
      await setUnlockPin(credentialId, pin)
      toast.success('PIN created', 'Use it to open Klyro when it locks itself.')
      finish()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-dvh place-items-center bg-ink px-5 py-10">
      <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }} className="w-full max-w-sm space-y-6">
        <div className="space-y-3 text-center">
          <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-acid/15 text-acid">
            <KeyRound className="size-7" />
          </span>
          <h1 className="font-display text-2xl font-semibold">{confirming ? 'Confirm your PIN' : 'Create your PIN'}</h1>
          <p className="text-sm text-dim">
            {confirming ? 'Enter the same 6 digits again.' : 'Six digits to open Klyro quickly when it locks itself. Sending money still needs your passkey.'}
          </p>
        </div>
        {!confirming ? (
          <>
            <PinField key="pin" label="PIN" value={pin} onChange={setPin} digits={UNLOCK_PIN_DIGITS} autoFocus hint={problem ?? undefined} />
            <Button variant="primary" className="h-12 w-full" disabled={pin.length !== UNLOCK_PIN_DIGITS || !!problem} onClick={() => setConfirming(true)}>
              Continue
            </Button>
          </>
        ) : (
          <>
            <PinField key="pin2" label="Confirm PIN" value={pin2} onChange={setPin2} digits={UNLOCK_PIN_DIGITS} autoFocus hint={mismatch ? "The PINs don't match." : undefined} />
            <Button variant="primary" className="h-12 w-full" disabled={pin2 !== pin || busy} onClick={save}>
              {busy ? 'Saving…' : 'Create PIN'}
            </Button>
            <Button variant="quiet" className="h-10 w-full" onClick={() => (setConfirming(false), setPin(''), setPin2(''))}>
              Start again
            </Button>
          </>
        )}
        <button type="button" onClick={finish} className="mx-auto block text-xs text-dim underline-offset-4 hover:text-fg hover:underline">
          Skip for now (set it later in Settings)
        </button>
      </motion.div>
    </div>
  )
}
