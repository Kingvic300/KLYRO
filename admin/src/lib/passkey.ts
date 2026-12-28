/** The staff member's own passkey, on this site's address: made once, then used to approve each recovery. */
import type { Assertion } from './api'

const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

/** Makes a passkey and returns the line for the server's STAFF_RECOVERY_PASSKEYS. It is public: it lets nobody sign. */
export async function makeStaffPasskey(email: string) {
  const c = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Klyro Admin', id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: email, displayName: email },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
      attestation: 'none',
    },
  })) as PublicKeyCredential | null
  const spki = c && (c.response as AuthenticatorAttestationResponse).getPublicKey()
  if (!c || !spki) throw new Error('No passkey was made. Try again.')
  // The key is the last 65 bytes of a P-256 SPKI.
  return `${email}:${b64url(c.rawId)}:${b64url(new Uint8Array(spki).slice(-65))}`
}

export async function signWithStaffPasskey(credentialId: string, challenge: string): Promise<Assertion> {
  const c = (await navigator.credentials.get({ publicKey: { rpId: location.hostname, challenge: bytes(challenge), allowCredentials: [{ type: 'public-key', id: bytes(credentialId) }], userVerification: 'required' } })) as PublicKeyCredential | null
  if (!c) throw new Error('Not confirmed.')
  const r = c.response as AuthenticatorAssertionResponse
  return { credentialId: b64url(c.rawId), authenticatorData: b64url(r.authenticatorData), clientDataJSON: b64url(r.clientDataJSON), signature: b64url(r.signature) }
}
