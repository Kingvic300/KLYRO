/**
 * What is kept in Google Drive: the person's half of the recovery code, with their password on it if they chose one. Only
 * ever a half, never a whole code. No network and no storage here (see drive.ts).
 */
import { base64 } from '@scure/base'
import { argonKey } from './argon'
import { readHalf } from './recoveryKey'

export const MIN_PASSWORD = 8

export interface SavedHalf {
  type: 'klyro-half'
  v: 1
  wallet: string
  createdAt: string
  /** The half as shown, or `locked` when the person chose a password. */
  half?: string
  locked?: { salt: string; iv: string; box: string }
}
const aes = async (password: string, salt: Uint8Array, use: 'encrypt' | 'decrypt') =>
  crypto.subtle.importKey('raw', new Uint8Array(await argonKey(password.normalize('NFKC'), salt)), 'AES-GCM', false, [use])
const bound = (wallet: string) => new TextEncoder().encode(`klyro/drive-half/v1|${wallet}`)

export async function packHalf(wallet: string, half: string, password?: string): Promise<SavedHalf> {
  if (!readHalf(half)) throw new Error('Only your half can be kept in Google Drive.')
  const file = { type: 'klyro-half' as const, v: 1 as const, wallet, createdAt: new Date().toISOString() }
  if (!password) return { ...file, half }
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bound(wallet) }, await aes(password, salt, 'encrypt'), new TextEncoder().encode(half))
  return { ...file, locked: { salt: base64.encode(salt), iv: base64.encode(iv), box: base64.encode(new Uint8Array(box)) } }
}

/** The half inside, as it was shown. */
export async function unpackHalf(f: SavedHalf, password?: string): Promise<string> {
  let half = f.half ?? ''
  if (f.locked) {
    if (!password) throw new Error('This backup has a password. Type it to go on.')
    const { salt, iv, box } = f.locked
    try {
      const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(base64.decode(iv)), additionalData: bound(f.wallet) }, await aes(password, base64.decode(salt), 'decrypt'), new Uint8Array(base64.decode(box)))
      half = new TextDecoder().decode(out)
    } catch {
      throw new Error('That password does not open this backup.')
    }
  }
  if (!readHalf(half)) throw new Error('The backup in Google Drive is damaged. Type your half instead, if you kept it somewhere else too.')
  return half
}

/** A file as read from Drive, or null when it is not one of ours for this wallet. */
export function parseHalf(x: unknown, wallet: string): SavedHalf | null {
  const f = x as SavedHalf | null
  const l = f?.locked
  return f?.type === 'klyro-half' && f.v === 1 && f.wallet === wallet && (typeof f.half === 'string' || (typeof l?.salt === 'string' && typeof l.iv === 'string' && typeof l.box === 'string')) ? f : null
}
