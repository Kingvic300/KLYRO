/**
 * Tap to pay: small payments from this device without a passkey prompt.
 *
 * The passkey approves (once) a session key that can only send one token, up to a total
 * allowance, until an expiry: the wallet contract enforces all three. This device also keeps a
 * per-payment cap, so anything bigger still asks for the passkey.
 *
 * The session key's secret is encrypted with an AES key that is generated inside the browser as
 * non-extractable and kept in IndexedDB: page scripts can use it on this device, but it cannot be
 * read out or copied to another machine.
 */
import { secretBytes } from './stellar'

export interface TapToPay {
  sessionKey: string
  /** The same allowance on the wallet's Starknet account (a key derived from the same secret). */
  starkKey?: string
  asset: 'USDC' | 'XLM'
  /** Total the wallet will let this key spend, in whole tokens. */
  limit: string
  /** Largest single payment that skips the passkey, in whole tokens. */
  perPay: string
  expiresAt: number
  iv: string
  secret: string
}

const meta = (address: string) => `klyro.tap.${address}`
const DB = 'klyro-keys'
const STORE = 'keys'

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE)
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
async function idb<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  return new Promise((resolve, reject) => {
    const req = f(d.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export function tapToPay(address: string | null): TapToPay | null {
  if (!address) return null
  try {
    const t = JSON.parse(localStorage.getItem(meta(address)) ?? 'null') as TapToPay | null
    return t && t.expiresAt * 1000 > Date.now() ? t : null
  } catch {
    return null
  }
}

export async function saveTapToPay(address: string, s: { sessionKey: string; starkKey?: string; secret: string; asset: 'USDC' | 'XLM'; limit: string; perPay: string; expiresAt: number }) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  await idb('readwrite', (st) => st.put(key, `tap:${address}`))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(s.secret)))
  const t: TapToPay = { sessionKey: s.sessionKey, starkKey: s.starkKey, asset: s.asset, limit: s.limit, perPay: s.perPay, expiresAt: s.expiresAt, iv: b64(iv), secret: b64(ct) }
  localStorage.setItem(meta(address), JSON.stringify(t))
  emit()
}

/** The session key's raw secret, for signing one payment. */
export async function openTapToPay(address: string, t: TapToPay): Promise<Uint8Array> {
  const key = await idb<CryptoKey | undefined>('readonly', (st) => st.get(`tap:${address}`))
  if (!key) throw new Error('Tap to pay is no longer set up on this device. Turn it on again in Security.')
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(t.iv) }, key, unb64(t.secret))
  return secretBytes(new TextDecoder().decode(pt))
}

export async function forgetTapToPay(address: string) {
  localStorage.removeItem(meta(address))
  await idb('readwrite', (st) => st.delete(`tap:${address}`)).catch(() => {})
  emit()
}

const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
export const onTapToPay = (f: () => void) => (subs.add(f), () => void subs.delete(f))
