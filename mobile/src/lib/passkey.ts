/**
 * The phone's own fingerprint or face sign-in. It is the same passkey the web app uses (same domain, RP_ID), so an account made
 * in either opens in both. The phone allows it only for an app the domain names: see mobile/README.md.
 */
import { getRandomValues } from 'expo-crypto'
import { Passkey, type PasskeyGetResult } from 'react-native-passkey'
import { fromB64url, toB64, toB64url } from '@klyro/web/bytes'
import { publicKeyOf, toUrlSafe } from './attestation'
import { RP_ID } from './config'

/** What the server checks: every field base64url. */
export interface Assertion {
  credentialId: string
  authenticatorData: string
  clientDataJSON: string
  signature: string
}

/** The person closed the prompt. Never shown as an error. */
export class Cancelled extends Error {}
export class PasskeyError extends Error {}

export const passkeysSupported = () => Passkey.isSupported()

function explain(e: unknown): Error {
  const code = (e as { error?: string } | null)?.error ?? ''
  if (code === 'UserCancelled' || code === 'Aborted' || code === 'Interrupted') return new Cancelled('Cancelled.')
  if (code === 'NoCredentials') return new PasskeyError('No Klyro sign-in was found on this phone. Create an account, or sign in with the phone you used before.')
  if (code === 'CredentialAlreadyExists') return new PasskeyError('This phone already has a Klyro sign-in. Tap “I already have an account”.')
  if (code === 'NotSupported' || code === 'NoCreateOption') return new PasskeyError('Turn on a screen lock with your fingerprint or face, then try again.')
  if (code === 'BadConfiguration') return new PasskeyError('This version of the app is not linked to Klyro yet. Update the app, or use Klyro in your browser.')
  if (code === 'TimedOut') return new PasskeyError('That took too long. Try again.')
  return new PasskeyError((e as { message?: string } | null)?.message || 'Your phone could not confirm it’s you. Try again.')
}

export async function createPasskey(label: string) {
  try {
    const r = await Passkey.create({
      rp: { id: RP_ID, name: 'Klyro' },
      user: { id: toB64url(getRandomValues(new Uint8Array(16))), name: label, displayName: label },
      challenge: toB64url(getRandomValues(new Uint8Array(32))),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      timeout: 120_000,
    })
    return { credentialId: toUrlSafe(r.rawId || r.id), publicKey: toB64(publicKeyOf(fromB64url(toUrlSafe(r.response.attestationObject)))), label }
  } catch (e) {
    throw e instanceof Error && !(e as { error?: string }).error ? e : explain(e)
  }
}

/** Signs a 32-byte challenge. Without `credentialId` the person picks which Klyro sign-in to use. */
export async function signChallenge(challenge: Uint8Array, credentialId?: string): Promise<Assertion> {
  let r: PasskeyGetResult
  try {
    r = await Passkey.get({
      challenge: toB64url(challenge),
      rpId: RP_ID,
      userVerification: 'required',
      timeout: 120_000,
      ...(credentialId ? { allowCredentials: [{ type: 'public-key' as const, id: credentialId }] } : {}),
    })
  } catch (e) {
    throw explain(e)
  }
  return {
    credentialId: toUrlSafe(r.rawId || r.id),
    authenticatorData: toUrlSafe(r.response.authenticatorData),
    clientDataJSON: toUrlSafe(r.response.clientDataJSON),
    signature: toUrlSafe(r.response.signature),
  }
}
