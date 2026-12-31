/** Creating an account, signing in, and confirming it's you. */
import { loginChallenge } from '@klyro/sdk/login'
import { fromB64url } from '@klyro/web/bytes'
import { call, KlyroError } from './api'
import { createPasskey, signChallenge } from './passkey'
import { clearCache } from './query'
import { deviceId, endSession, liveToken, saveSession, session, TOKEN_TTL_MS } from './session'

/** What is signed is worked out here from the server's nonce, never a value the server chose: that could be a payment. */
function challengeFrom(nonce: string | undefined) {
  if (!nonce) throw new KlyroError('Sign-in is not available. Update Klyro and try again.', 'unsupported', 400)
  return loginChallenge(fromB64url(nonce))
}

export async function createAccount(label: string) {
  const made = await createPasskey(label)
  const { address } = await call<{ address: string }>('POST', '/v1/stellar/accounts', { publicKey: made.publicKey, credentialId: made.credentialId, label, device: await deviceId() })
  clearCache()
  await saveSession({ ...made, address, token: null, exp: 0 })
}

export async function signIn() {
  const ch = await call<{ id: string; nonce?: string }>('POST', '/v1/stellar/auth/discover', {})
  const assertion = await signChallenge(challengeFrom(ch.nonce))
  const v = await call<{ token: string; address: string; publicKey: string; credentialId: string; label: string }>('POST', '/v1/stellar/auth/discover/verify', { id: ch.id, assertion, device: await deviceId() })
  clearCache()
  await saveSession({ address: v.address, publicKey: v.publicKey, credentialId: v.credentialId, label: v.label, token: v.token, exp: Date.now() + TOKEN_TTL_MS })
}

let confirming: Promise<void> | null = null
/** A fingerprint or face check now, for the account already open here. Several screens asking at once share one prompt. */
export function confirmItsYou(): Promise<void> {
  confirming ??= (async () => {
    const s = session()
    if (!s) throw new KlyroError('Sign in first.', 'no_account', 400)
    const ch = await call<{ id: string; nonce?: string }>('POST', '/v1/stellar/auth/challenge', { address: s.address })
    const assertion = await signChallenge(challengeFrom(ch.nonce), s.credentialId)
    const v = await call<{ token: string }>('POST', '/v1/stellar/auth/verify', { id: ch.id, publicKey: s.publicKey, assertion, device: await deviceId() })
    await saveSession({ ...s, token: v.token, exp: Date.now() + TOKEN_TTL_MS })
  })().finally(() => (confirming = null))
  return confirming
}
export async function ensureSignedIn() {
  if (!liveToken()) await confirmItsYou()
}

export async function signOut() {
  clearCache()
  await endSession()
}
