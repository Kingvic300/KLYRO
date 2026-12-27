/** Stellar addresses and keys as text (strkey): made, read, and checked by their check digits. */
import { base32 } from '@scure/base'

function crc16(b: Uint8Array) {
  let crc = 0
  for (const x of b) {
    crc ^= x << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}
export function strkey(version: number, payload: Uint8Array) {
  const body = new Uint8Array([version, ...payload])
  const c = crc16(body)
  return base32.encode(new Uint8Array([...body, c & 0xff, c >> 8])).replace(/=+$/, '')
}
export function strkeyDecode(s: string) {
  const raw = base32.decode(s + '='.repeat((8 - (s.length % 8)) % 8))
  const body = raw.slice(0, -2)
  const c = crc16(body)
  if (raw[raw.length - 2] !== (c & 0xff) || raw[raw.length - 1] !== c >> 8) throw new Error('bad checksum')
  return body
}
/** G (account), C (contract) or M (account plus a 64-bit ID, used by exchanges instead of a memo). */
export function isStellarAddress(s: string) {
  if (!/^[GC][A-Z2-7]{55}$/.test(s) && !/^M[A-Z2-7]{68}$/.test(s)) return false
  try {
    strkeyDecode(s)
    return true
  } catch {
    return false
  }
}
