/**
 * The recovery code: 128 random bits made on this device, for the networks guardians do not cover. From it come, on
 * this device only: the id its encrypted keys are filed under, the key that encrypts them (Bitcoin and Gno), and a
 * secp256k1 key whose address is added as an owner of the Base and Monad wallet. Klyro never receives the code.
 * No network and no storage here (see recoveryCode.ts).
 */
import { ed25519 } from '@noble/curves/ed25519.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { blake2b } from '@noble/hashes/blake2.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { base64 } from '@scure/base'

/* ------------------------------------------------------------------ the code itself */

/** Crockford's letters: no I, L, O or U, so a handwritten code reads one way. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CHECK = 4

function encode(bytes: Uint8Array): string {
  let bits = 0n
  for (const b of bytes) bits = (bits << 8n) | BigInt(b)
  let out = ''
  for (let i = 0; i < 32; i++, bits >>= 5n) out = LETTERS[Number(bits & 31n)] + out
  return out.match(/.{4}/g)!.join('-')
}

/** A new code, as shown: eight groups of four, the last ones checking the rest. */
export function newCode(): string {
  const secret = crypto.getRandomValues(new Uint8Array(16))
  return encode(concatBytes(secret, sha256(secret).slice(0, CHECK)))
}

/** The 16 bytes behind 32 typed letters, or null when `checkOf` them is not what the last letters say. */
function decode(text: string, checkOf: (secret: Uint8Array) => Uint8Array): Uint8Array | null {
  const t = text.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (t.length !== 32) return null
  let bits = 0n
  for (const c of t) {
    const n = LETTERS.indexOf(c)
    if (n < 0) return null
    bits = (bits << 5n) | BigInt(n)
  }
  const all = hexToBytes(bits.toString(16).padStart(40, '0'))
  const secret = all.slice(0, 16)
  const check = checkOf(secret)
  return all.slice(16).every((b, i) => b === check[i]) ? secret : null
}

/** The 16 secret bytes of a typed code, or null when it has a typing mistake. */
export const readCode = (text: string) => decode(text, sha256)

/* ------------------------------------------------------------------ the code in two halves */

/** Checked differently from a whole code, so one is never taken for the other. */
const halfCheck = (half: Uint8Array) => sha256(concatBytes(utf8ToBytes('klyro/recovery-half/v1'), half))
const xor = (a: Uint8Array, b: Uint8Array) => a.map((x, i) => x ^ b[i]!)

/** Cuts a code in two: `mine` for the person to keep, `klyro` for Klyro. Each alone is only random bytes. */
export function splitCode(secret: Uint8Array): { mine: string; klyro: string } {
  const half = crypto.getRandomValues(new Uint8Array(16))
  return { mine: encode(concatBytes(half, halfCheck(half).slice(0, CHECK))), klyro: bytesToHex(xor(secret, half)) }
}
/** The person's half as typed, or null when it is not one. */
export const readHalf = (text: string) => decode(text, halfCheck)
export const joinHalves = (mine: Uint8Array, klyro: string) => xor(mine, hexToBytes(klyro))

/** Fixed forever: changing any of these makes every saved code useless. */
const derive = (secret: Uint8Array, use: string) => hkdf(sha256, secret, utf8ToBytes('klyro/recovery-code/v1'), utf8ToBytes(use), 32)
export const vaultId = (secret: Uint8Array) => bytesToHex(derive(secret, 'vault-id'))
const evmKey = (secret: Uint8Array) => {
  let k = derive(secret, 'evm-owner')
  while (!secp256k1.utils.isValidSecretKey(k)) k = sha256(k)
  return k
}
export function evmOwnerOf(secret: Uint8Array): string {
  const pub = secp256k1.getPublicKey(evmKey(secret), false).slice(1)
  return `0x${bytesToHex(keccak_256(pub).slice(-20))}`
}
/** r ‖ s ‖ v over a 32-byte hash, as the wallet contract reads an address owner's signature. */
export function signWithCode(secret: Uint8Array, hash: Uint8Array): string {
  const sig = secp256k1.sign(hash, evmKey(secret), { prehash: false, format: 'recovered', lowS: true })
  return `0x${bytesToHex(sig.slice(1))}${(27 + sig[0]!).toString(16)}`
}

/** The code's own Sui address (Ed25519), named beside the wallet's keys as one that may sign for its Sui address. */
export function suiOwnerOf(secret: Uint8Array): string {
  return `0x${bytesToHex(blake2b(concatBytes(new Uint8Array([0]), ed25519.getPublicKey(derive(secret, 'sui-owner'))), { dkLen: 32 }))}`
}
/** Sui's signature form: scheme flag 0 ‖ signature ‖ public key, over the transaction's 32-byte digest. */
export function signSuiWithCode(secret: Uint8Array, digest: Uint8Array): string {
  const key = derive(secret, 'sui-owner')
  return base64.encode(concatBytes(new Uint8Array([0]), ed25519.sign(digest, key), ed25519.getPublicKey(key)))
}

/* ------------------------------------------------------------------ the encrypted keys */

export interface Vault {
  v: 1
  wallet: string
  /** The Base and Monad address, so a recovery can tell it is moving money out of the right wallet. */
  evm: string | null
  /** Private keys, hex. Null when this wallet had none, or it could not be read on this device. */
  btc: string | null
  gno: string | null
}
const aes = async (secret: Uint8Array, use: 'encrypt' | 'decrypt') => crypto.subtle.importKey('raw', new Uint8Array(derive(secret, 'vault-key')), 'AES-GCM', false, [use])

export async function seal(secret: Uint8Array, vault: Vault): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array(utf8ToBytes(vaultId(secret))) }, await aes(secret, 'encrypt'), new Uint8Array(utf8ToBytes(JSON.stringify(vault))))
  return base64.encode(concatBytes(iv, new Uint8Array(box)))
}
export async function unseal(secret: Uint8Array, ciphertext: string): Promise<Vault> {
  const b = base64.decode(ciphertext)
  try {
    const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12), additionalData: new Uint8Array(utf8ToBytes(vaultId(secret))) }, await aes(secret, 'decrypt'), b.slice(12))
    return JSON.parse(new TextDecoder().decode(out)) as Vault
  } catch {
    throw new Error('The saved keys could not be opened with this code.')
  }
}
