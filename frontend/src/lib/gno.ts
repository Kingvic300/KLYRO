/**
 * Gno.land in the wallet. Klyro holds no Gno key: as with Bitcoin, the key is derived on this phone from the
 * passkey's PRF secret each time it is needed, and is never stored or sent. Gno accepts only secp256k1 and
 * ed25519 signatures, so a passkey cannot sign for it directly.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { btcDevice, prfSecret, PrfUnsupported } from './btc'
import { gnoAddressOf, type GnoNet } from './gnoChain'
import type { PasskeyRecord } from './passkey'
import { GNO_PRF_SALT as PRF_SALT } from './prfSalts'

const enc = new TextEncoder()
/** Fixed forever, like the salt: changing either changes every wallet's address. */
const KEY_INFO = enc.encode('klyro/gno/v1/key')

export const GNO: GnoNet = {
  rpc: import.meta.env.VITE_GNO_RPC || 'https://rpc.gno.land:443',
  web: import.meta.env.VITE_GNO_WEB || 'https://gno.land',
  realm: import.meta.env.VITE_GNO_PAYLINK || '',
}

export function gnoKeyFromPrf(prf: Uint8Array): Uint8Array {
  let k = hkdf(sha256, prf, enc.encode('klyro/gno/v1/salt'), KEY_INFO, 32)
  for (let i = 0; i < 8 && !secp256k1.utils.isValidSecretKey(k); i++) k = sha256(k)
  if (!secp256k1.utils.isValidSecretKey(k)) throw new Error('Could not make a Gno key.')
  return k
}

/** The Gno key of this passkey. The caller wipes it (`key.fill(0)`) as soon as it has signed. */
export async function gnoKey(passkey: PasskeyRecord): Promise<Uint8Array> {
  const device = btcDevice()
  if (!device.ok) throw new PrfUnsupported('The Gno wallet works on a phone or tablet. Open Klyro on your phone.')
  const prf = await prfSecret(passkey, PRF_SALT, 'Gno')
  try {
    return gnoKeyFromPrf(prf)
  } finally {
    prf.fill(0)
  }
}

/** Two prompts, once: a passkey that gives a different secret each time would lose whatever is sent to it. */
export async function createGnoAddress(passkey: PasskeyRecord): Promise<string> {
  const addressOnce = async () => {
    const key = await gnoKey(passkey)
    try {
      return gnoAddressOf(key)
    } finally {
      key.fill(0)
    }
  }
  const address = await addressOnce()
  if (address !== (await addressOnce())) throw new PrfUnsupported("This phone's fingerprint or face sign-in gives a different secret each time, so a Gno wallet cannot be made safely. Nothing was created.")
  return address
}
