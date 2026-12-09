/**
 * A wallet PIN for a computer without a passkey. The phone approves (once, with its passkey) a
 * session key that can only send one token, up to a spending cap, until an expiry: the wallet
 * contract enforces all three. This computer keeps the session key encrypted with the PIN
 * (Argon2id, AES-GCM) and never sends it anywhere; payments are signed here.
 */
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { fromB64, toB64 } from './bytes'
import { clearFails, pinWaitSeconds, recordFail } from './passkey'
import { secretBytes } from './stellar'

export const WALLET_PIN_DIGITS = 6
const ARGON = { t: 3, m: 64 * 1024, p: 1, dkLen: 32 }
const enc = new TextEncoder()
const key = (address: string) => `klyro.walletPin.${address}`

export interface WalletPin {
  sessionKey: string
  /** The same allowance on the wallet's Starknet account (a key derived from the same secret). */
  starkKey?: string
  asset: 'USDC' | 'XLM'
  limit: string
  expiresAt: number
  salt: string
  iv: string
  secret: string
}

export function walletPin(address: string | null): WalletPin | null {
  if (!address) return null
  try {
    const w = JSON.parse(localStorage.getItem(key(address)) ?? 'null') as WalletPin | null
    return w && w.expiresAt * 1000 > Date.now() ? w : null
  } catch {
    return null
  }
}
export const forgetWalletPin = (address: string) => localStorage.removeItem(key(address))

export function pinProblem(pin: string) {
  if (!new RegExp(`^\\d{${WALLET_PIN_DIGITS}}$`).test(pin)) return `Use ${WALLET_PIN_DIGITS} digits.`
  if (/^(\d)\1+$/.test(pin) || '01234567890123'.includes(pin) || '98765432109876'.includes(pin)) return 'That PIN is too easy to guess. Avoid repeated or sequential digits.'
  return null
}

async function aes(pin: string, salt: Uint8Array) {
  const bytes = await argon2idAsync(enc.encode(pin), salt, ARGON)
  const k = await crypto.subtle.importKey('raw', new Uint8Array(bytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  bytes.fill(0)
  return k
}

/** Encrypts the session key's secret (S…) with the PIN and keeps it on this computer. */
export async function saveWalletPin(address: string, pin: string, s: { sessionKey: string; starkKey?: string; secret: string; asset: 'USDC' | 'XLM'; limit: string; expiresAt: number }) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(pin, salt), enc.encode(s.secret)))
  const w: WalletPin = { sessionKey: s.sessionKey, starkKey: s.starkKey, asset: s.asset, limit: s.limit, expiresAt: s.expiresAt, salt: toB64(salt), iv: toB64(iv), secret: toB64(ct) }
  localStorage.setItem(key(address), JSON.stringify(w))
}

/** The session key's raw secret, if the PIN is right. Wrong PINs back off like the old browser key. */
export async function openWalletPin(w: WalletPin, pin: string): Promise<Uint8Array> {
  const waiting = pinWaitSeconds()
  if (waiting) throw new Error(`Too many wrong PINs. Try again in ${waiting < 60 ? `${waiting}s` : `${Math.ceil(waiting / 60)} min`}.`)
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(fromB64(w.iv)) }, await aes(pin, fromB64(w.salt)), new Uint8Array(fromB64(w.secret)))
    clearFails()
    return secretBytes(new TextDecoder().decode(pt))
  } catch {
    const f = recordFail()
    throw new Error(f.wait ? `Wrong PIN. Locked for ${f.wait < 60 ? `${f.wait}s` : `${Math.ceil(f.wait / 60)} min`}.` : `Wrong PIN. ${f.left} ${f.left === 1 ? 'try' : 'tries'} left before a wait.`)
  }
}
