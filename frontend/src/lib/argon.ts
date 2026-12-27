/**
 * Argon2id for PINs (64 MB, 3 passes: slow to guess on purpose). In WebAssembly it takes about a seventh of the
 * time it takes in JavaScript, with the same result, so PINs set before still open. Where WebAssembly is
 * blocked (iOS Lockdown Mode), the JavaScript one runs.
 */
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { argon2id } from 'hash-wasm'

const PASSES = 3
const MEMORY_KB = 64 * 1024

export async function argonKey(pin: string, salt: Uint8Array): Promise<Uint8Array> {
  const password = new TextEncoder().encode(pin)
  try {
    return await argon2id({ password, salt, iterations: PASSES, memorySize: MEMORY_KB, parallelism: 1, hashLength: 32, outputType: 'binary' })
  } catch {
    return argon2idAsync(password, salt, { t: PASSES, m: MEMORY_KB, p: 1, dkLen: 32 })
  }
}
