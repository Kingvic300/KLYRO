/**
 * A quick unlock PIN for a device where the passkey has already signed in. It reopens the wallet
 * after an automatic lock (inactivity or the sign-in timer) in the same browser session; a closed
 * browser or a manual lock still needs the passkey. Only an Argon2id hash is stored, never the PIN,
 * and wrong PINs back off. It unlocks the screen only: moving money still needs the passkey (or the
 * wallet PIN's capped allowance on a computer).
 */
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { fromB64, toB64 } from './bytes'
import { clearFails, pinWaitSeconds, recordFail } from './passkey'

export const UNLOCK_PIN_DIGITS = 6
const ARGON = { t: 3, m: 64 * 1024, p: 1, dkLen: 32 }
const key = (credentialId: string) => `klyro.unlockPin.${credentialId}`

export const hasUnlockPin = (credentialId: string | undefined) => !!credentialId && !!localStorage.getItem(key(credentialId))
export const removeUnlockPin = (credentialId: string) => localStorage.removeItem(key(credentialId))

const hash = async (pin: string, salt: Uint8Array) => new Uint8Array(await argon2idAsync(new TextEncoder().encode(pin), salt, ARGON))

export async function setUnlockPin(credentialId: string, pin: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  localStorage.setItem(key(credentialId), JSON.stringify({ salt: toB64(salt), hash: toB64(await hash(pin, salt)) }))
}

/** True when `pin` is right; throws with a wait message after too many wrong tries. */
export async function checkUnlockPin(credentialId: string, pin: string) {
  const waiting = pinWaitSeconds()
  if (waiting) throw new Error(`Too many wrong PINs. Try again in ${waiting < 60 ? `${waiting}s` : `${Math.ceil(waiting / 60)} min`}, or use your fingerprint or face.`)
  const raw = localStorage.getItem(key(credentialId))
  if (!raw) return false
  const v = JSON.parse(raw) as { salt: string; hash: string }
  const got = await hash(pin, fromB64(v.salt))
  const want = fromB64(v.hash)
  let diff = got.length ^ want.length
  for (let i = 0; i < Math.min(got.length, want.length); i++) diff |= got[i] ^ want[i]
  if (diff === 0) {
    clearFails()
    return true
  }
  const f = recordFail()
  throw new Error(f.wait ? `Wrong PIN. Locked for ${f.wait < 60 ? `${f.wait}s` : `${Math.ceil(f.wait / 60)} min`}.` : `Wrong PIN. ${f.left} ${f.left === 1 ? 'try' : 'tries'} left before a wait.`)
}
