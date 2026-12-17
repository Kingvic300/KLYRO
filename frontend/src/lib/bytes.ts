/** Byte encodings used in the browser: base58, base64, base64url and hex. */
import { base58, base64, base64urlnopad, hex } from '@scure/base'
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'

export const enc = new TextEncoder()
export const dec = new TextDecoder()

export const toB58 = (b: Uint8Array) => base58.encode(b)
export const fromB58 = (s: string) => base58.decode(s)
export const toB64 = (b: Uint8Array) => base64.encode(b)
export const fromB64 = (s: string) => base64.decode(s)
export const toB64url = (b: Uint8Array) => base64urlnopad.encode(b)
export const fromB64url = (s: string) => base64urlnopad.decode(s.replace(/=+$/, ''))
export const toHex = (b: Uint8Array) => hex.encode(b)

export const sha256 = (b: Uint8Array) => nobleSha256(b)

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

export function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export const u8 = (buf: ArrayBuffer | ArrayBufferView) =>
  buf instanceof ArrayBuffer
    ? new Uint8Array(buf)
    : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)

export function short(addr: string, n = 4) {
  return addr.length <= n * 2 + 1 ? addr : `${addr.slice(0, n)}…${addr.slice(-n)}`
}

export function isBase58Address(s: string) {
  try {
    return fromB58(s.trim()).length === 32
  } catch {
    return false
  }
}

/**
 * A pasted address, without what copying adds: invisible characters (zero-width, BOM, no-break space),
 * whitespace, and quotes, backticks, brackets or sentence punctuation around it. A leading '-' stays (TON raw form).
 */
export const cleanAddress = (s: string) =>
  s
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00A0\s]/g, '')
    .replace(/^[`'"“”‘’(<[{]+/, '')
    .replace(/[`'"“”‘’)>\]}.,;:!?]+$/, '')
