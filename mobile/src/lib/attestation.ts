/** Reading the public key out of a new passkey, and writing keys the way Klyro stores them. */
import { concat, dec } from '@klyro/web/bytes'

/** Minimal CBOR reader: enough for an attestationObject and a COSE EC2 key. */
function cbor(bytes: Uint8Array) {
  let o = 0
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const len = (info: number): number => {
    if (info < 24) return info
    if (info === 24) return bytes[o++]!
    if (info === 25) return ((o += 2), view.getUint16(o - 2))
    if (info === 26) return ((o += 4), view.getUint32(o - 4))
    throw new Error('Unsupported CBOR length')
  }
  const item = (): unknown => {
    const b = bytes[o++]!
    const n = b & 31
    switch (b >> 5) {
      case 0:
        return len(n)
      case 1:
        return -1 - len(n)
      case 2: {
        const l = len(n)
        return bytes.slice(o, (o += l))
      }
      case 3: {
        const l = len(n)
        return dec.decode(bytes.slice(o, (o += l)))
      }
      case 4: {
        const l = len(n)
        return Array.from({ length: l }, item)
      }
      case 5: {
        const m = new Map<unknown, unknown>()
        for (let i = len(n); i > 0; i--) {
          const k = item()
          m.set(k, item())
        }
        return m
      }
      case 7:
        if (n === 20) return false
        if (n === 21) return true
        if (n === 22) return null
    }
    throw new Error('Unsupported CBOR value')
  }
  return item()
}

/** The new passkey's public key from its attestationObject, compressed (33 bytes). */
export function publicKeyOf(attestationObject: Uint8Array): Uint8Array {
  const authData = (cbor(attestationObject) as Map<string, unknown>).get('authData')
  if (!(authData instanceof Uint8Array) || !(authData[32]! & 0x40)) throw new Error('Your phone returned no key. Try again.')
  // rpIdHash 32, flags 1, counter 4, aaguid 16, then the credential id's length and the id itself.
  const idLen = (authData[53]! << 8) | authData[54]!
  const key = cbor(authData.slice(55 + idLen)) as Map<number, unknown>
  const x = key.get(-2)
  const y = key.get(-3)
  if (key.get(3) !== -7 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error('Your phone made a kind of key Klyro cannot use.')
  return concat(Uint8Array.of(y[31]! & 1 ? 3 : 2), x)
}

/** Ids come back as base64 or base64url depending on the phone; Klyro compares base64url without padding. */
export const toUrlSafe = (s: string) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
