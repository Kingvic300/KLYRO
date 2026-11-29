import { base58, base64, base64urlnopad } from '@scure/base'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Accepts base64url (with or without padding) or standard base64. */
export function decodeB64(s: string): Uint8Array {
  const clean = s.trim()
  if (/^[A-Za-z0-9_-]*={0,2}$/.test(clean)) return base64urlnopad.decode(clean.replace(/=+$/, ''))
  return base64.decode(clean)
}
export const b64url = (b: Uint8Array) => base64urlnopad.encode(b)
export const b64 = (b: Uint8Array) => base64.encode(b)
export const b58 = (b: Uint8Array) => base58.encode(b)
export const sha256 = (b: Uint8Array | string) => new Uint8Array(createHash('sha256').update(b).digest())
export const randomToken = (n = 32) => b64url(new Uint8Array(randomBytes(n)))
export const hmacHex = (key: string, v: string) => createHmac('sha256', key).update(v).digest('hex').slice(0, 32)
export function safeEqual(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && timingSafeEqual(a, b)
}
export function isAddress(s: unknown): s is string {
  if (typeof s !== 'string') return false
  try {
    return base58.decode(s).length === 32
  } catch {
    return false
  }
}
/** JSON with bigint as decimal strings. */
export const jsonSafe = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))
