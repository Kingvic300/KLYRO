/** Who is signed in on this phone: the account, the passkey that signs for it, and the server's token. */
import { randomUUID } from 'expo-crypto'
import { useSyncExternalStore } from 'react'
import { read, wipe, writeSecret } from './storage'

export interface Session {
  address: string
  /** The compressed P-256 public key, base64. */
  publicKey: string
  credentialId: string
  label: string
  token: string | null
  /** When the token stops working, unless it is used before. */
  exp: number
}
/** The server keeps a sign-in 30 days from its last use; stop a little early. */
export const TOKEN_TTL_MS = 30 * 24 * 3600_000 - 5 * 60_000

let current: Session | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export function openSession() {
  current = read<Session>('klyro.session')
  emit()
}
export const session = () => current
export const useSession = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => current,
  )

export async function saveSession(s: Session) {
  await writeSecret('klyro.session', s)
  current = s
  emit()
}
export function liveToken(): string | null {
  return current?.token && Date.now() < current.exp ? current.token : null
}
let slidAt = 0
/** The server extends a sign-in each time it is used. Written at most once an hour: the Keychain is slow. */
export function slideToken() {
  if (!current?.token || Date.now() - slidAt < 3600_000) return
  slidAt = Date.now()
  current = { ...current, exp: Date.now() + TOKEN_TTL_MS }
  void writeSecret('klyro.session', current).catch(() => {})
}
/** `token`: the one the server refused. A newer one, from a sign-in made meanwhile, is kept. */
export function dropToken(token: string) {
  if (current?.token !== token) return
  current = { ...current, token: null }
  void writeSecret('klyro.session', current).catch(() => {})
  emit()
}
export async function endSession() {
  await wipe()
  current = null
  emit()
}

/** A random id for this phone. The server flags a sign-in only from a device it has not seen. */
export async function deviceId() {
  const known = read<string>('klyro.device')
  if (known) return known
  const id = randomUUID()
  await writeSecret('klyro.device', id)
  return id
}
