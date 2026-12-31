/** The browser preview's stand-in for the phone's passkey: always says yes, and signs nothing real. Never in a phone build. */
import { toB64url } from '@klyro/web/bytes'
import { FAKE_ATTESTATION } from './fake'

const wait = () => new Promise((r) => setTimeout(r, 500))
const id = toB64url(new Uint8Array(16).fill(9))
export const Passkey = {
  isSupported: () => true,
  async create() {
    await wait()
    return { id, rawId: id, type: 'public-key', response: { clientDataJSON: '', attestationObject: FAKE_ATTESTATION } }
  },
  async get() {
    await wait()
    return { id, rawId: id, type: 'public-key', response: { authenticatorData: 'AAAA', clientDataJSON: 'AAAA', signature: 'AAAA' } }
  },
}
