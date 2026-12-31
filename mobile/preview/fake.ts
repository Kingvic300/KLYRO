/** A made-up attestation, in the shape a phone gives, for the preview and the tests. */
import { base64urlnopad } from '@scure/base'

export const POINT = new Uint8Array([...Array(32).fill(0).map((_, i) => i + 1), ...Array(32).fill(0).map((_, i) => 200 - i)])
const text = (s: string) => [0x60 + s.length, ...new TextEncoder().encode(s)]
const bytes = (b: number[]) => (b.length < 24 ? [0x40 + b.length, ...b] : [0x58, b.length, ...b])
const cose = [0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, ...bytes([...POINT.slice(0, 32)]), 0x22, ...bytes([...POINT.slice(32)])]
const authData = [...Array(32).fill(7), 0x45, 0, 0, 0, 0, ...Array(16).fill(0), 0, 16, ...Array(16).fill(9), ...cose]
export const ATTESTATION = new Uint8Array([0xa3, ...text('fmt'), ...text('none'), ...text('attStmt'), 0xa0, ...text('authData'), ...bytes(authData)])
export const FAKE_ATTESTATION = base64urlnopad.encode(ATTESTATION)
