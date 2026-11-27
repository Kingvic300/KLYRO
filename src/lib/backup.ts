import { fromB64url, toB64url, enc, dec } from './bytes'
import type { Account } from './store'

/**
 * A backup file restores a wallet on another browser.
 * - Passkey wallets: the private key never leaves the authenticator; the file only
 *   tells the new device which smart account a synced passkey belongs to.
 * - Browser-key wallets: the file carries the key, still encrypted with the PIN
 *   (Argon2id). It is only as strong as the PIN, so store it somewhere private.
 */
export interface Backup {
  v: 1
  type: 'klyro-backup'
  createdAt: number
  account: Account
}

export function makeBackup(account: Account): Blob {
  const b: Backup = { v: 1, type: 'klyro-backup', createdAt: Date.now(), account }
  return new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' })
}

export function downloadBackup(account: Account) {
  const url = URL.createObjectURL(makeBackup(account))
  const a = document.createElement('a')
  a.href = url
  a.download = `klyro-${account.passkey.label.replace(/[^\w-]+/g, '-').toLowerCase()}-${account.address.slice(0, 6)}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function readBackup(file: File): Promise<Backup> {
  if (file.size > 64_000) throw new Error('That file is too large to be a Klyro backup.')
  let b: Backup
  try {
    b = JSON.parse(await file.text())
  } catch {
    throw new Error('That file is not valid JSON.')
  }
  const a = b?.account
  if (b?.type !== 'klyro-backup' || b.v !== 1 || !a?.address || !a?.vault || !a?.passkey?.publicKey || !a?.passkey?.credentialId)
    throw new Error('That file is not a Klyro backup.')
  if (a.passkey.kind === 'browser' && !a.passkey.wrapped) throw new Error('This backup is missing its encrypted key.')
  return b
}

/* ---------------------------------------------------------------- guardian recovery request */

export interface RecoveryRequest {
  v: 1
  account: string // smart account address being recovered
  newPublicKey: string // base64 compressed P-256 key of the new signer
  kind: 'webauthn' | 'browser'
  createdAt: number
}

export const encodeRequest = (r: RecoveryRequest) => toB64url(enc.encode(JSON.stringify(r)))
export function decodeRequest(code: string): RecoveryRequest | null {
  try {
    const r = JSON.parse(dec.decode(fromB64url(code.trim())))
    return r?.v === 1 && typeof r.account === 'string' && typeof r.newPublicKey === 'string' ? r : null
  } catch {
    return null
  }
}
