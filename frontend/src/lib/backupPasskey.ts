/**
 * Backup passkeys on Bitcoin and Gno.land. The keys there come from the passkey that made the wallet, so another passkey
 * opens them from a copy: encrypted on this device with a secret only that other passkey gives (WebAuthn PRF), and kept by
 * Klyro, which cannot read it. The addresses stay the same. On the other networks every passkey is a key of the account itself.
 */
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { btcAddressOf, btcDevice, btcKey, prfSecret, PrfUnsupported } from './btc'
import { gnoKey } from './gno'
import { gnoAddressOf } from './gnoChain'
import { signChallenge, type PasskeyRecord } from './passkey'
import { seal, unseal } from './recoveryKey'
import { assertionWire, call, myAddress } from './stellar'

/** Fixed forever: changing it makes every saved copy useless. */
const PRF_SALT = utf8ToBytes('klyro/backup-passkey/v1/prf-salt')

export interface PasskeyVault {
  publicKey: string
  ciphertext: string
  /** The passkey that made the copy, so one that opens these keys by itself. */
  savedBy: string
  btc: boolean
  gno: boolean
}
type Coin = 'btc' | 'gno'
/** This passkey is not the one that made that wallet, and no copy was made for it. */
export class NotHolder extends Error {}
const COINS = { btc: { name: 'Bitcoin', own: btcKey, addressOf: btcAddressOf }, gno: { name: 'Gno', own: gnoKey, addressOf: gnoAddressOf } }

/** One spelling for a passkey's public key, whichever form it comes in. */
export const keyId = (b64: string) => bytesToHex(p256.Point.fromBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))).toBytes(true))
export const sameKey = (a: string, b: string) => keyId(a) === keyId(b)

const path = (wallet: string) => `/v1/stellar/accounts/${wallet}/passkey-vaults`
export const passkeyVaults = (wallet: string) => call<{ items: PasskeyVault[] }>('GET', path(wallet), undefined, true).then((r) => r.items)

/** Whether `publicKey` opens the wallet's coin: by itself, or from a copy made for it. Null when nothing says so yet. */
export function opens(vaults: PasskeyVault[], publicKey: string, coin: Coin): boolean | null {
  const mine = vaults.find((v) => sameKey(v.publicKey, publicKey))
  if (mine?.[coin]) return true
  if (vaults.some((v) => v[coin] && sameKey(v.savedBy, publicKey))) return true
  return vaults.some((v) => v[coin]) ? false : null
}

/**
 * The private key behind `address`, from this device's passkey: its own, or the copy made for it. Never a key for another
 * address. The caller wipes it (`key.fill(0)`) as soon as it has signed.
 */
async function walletKey(coin: Coin, passkey: PasskeyRecord, address: string): Promise<Uint8Array> {
  const c = COINS[coin]
  const wallet = myAddress()
  const vault = wallet ? (await passkeyVaults(wallet).catch(() => [])).find((v) => v[coin] && sameKey(v.publicKey, passkey.publicKey)) : undefined
  let key: Uint8Array
  if (vault) {
    const device = btcDevice()
    if (!device.ok) throw new PrfUnsupported(`The ${c.name} wallet works on a phone or tablet. ${device.fix}`)
    const secret = await prfSecret(passkey, PRF_SALT, c.name)
    try {
      key = hexToBytes((await open(secret, vault.ciphertext, wallet!))[coin]!)
    } finally {
      secret.fill(0)
    }
  } else key = await c.own(passkey)
  if (c.addressOf(key) === address) return key
  key.fill(0)
  throw new NotHolder(`This device cannot open your ${c.name} wallet yet. On the phone that made it, open Security, then Devices, and add this device there.`)
}
export const btcWalletKey = (passkey: PasskeyRecord, address: string) => walletKey('btc', passkey, address)
export const gnoWalletKey = (passkey: PasskeyRecord, address: string) => walletKey('gno', passkey, address)

async function open(secret: Uint8Array, ciphertext: string, wallet: string) {
  const v = await unseal(secret, ciphertext).catch(() => null)
  if (!v || v.wallet !== wallet) throw new Error('The saved copy could not be opened with this device. Add this device again from the phone that made the wallet.')
  return v
}

/**
 * Lets `target`, another passkey of the wallet, open its Bitcoin and Gno keys. Both passkeys are asked for here: this
 * device's for the keys, and the target's (over a QR code when it is on another phone) for the secret that locks the copy.
 */
export async function coverPasskey(wallet: string, holder: PasskeyRecord, target: { publicKey: string; credentialId: string; label: string }, addresses: { btc: string | null; gno: string | null }, step: (text: string) => void) {
  const rec = { ...holder, credentialId: target.credentialId, publicKey: target.publicKey, kind: 'webauthn' as const }
  const keys: Record<Coin, string | null> = { btc: null, gno: null }
  let refused: NotHolder | null = null
  for (const coin of ['btc', 'gno'] as const) {
    if (!addresses[coin]) continue
    step(`Confirm with this device to read your ${COINS[coin].name} key…`)
    try {
      const k = await walletKey(coin, holder, addresses[coin])
      keys[coin] = bytesToHex(k)
      k.fill(0)
    } catch (e) {
      // The other coin may still be this device's.
      if (!(e instanceof NotHolder)) throw e
      refused = e
    }
  }
  if (!keys.btc && !keys.gno) throw refused ?? new Error('You have no Bitcoin or Gno wallet yet.')
  step(`Now confirm with ${target.label}…`)
  const secret = await prfSecret(rec, PRF_SALT, 'Bitcoin or Gno', true)
  let ciphertext: string
  try {
    // What an earlier copy opens stays in the new one.
    const old = (await passkeyVaults(wallet)).find((v) => sameKey(v.publicKey, target.publicKey))
    if (old && ((old.btc && !keys.btc) || (old.gno && !keys.gno))) {
      const had = await open(secret, old.ciphertext, wallet)
      keys.btc ??= had.btc
      keys.gno ??= had.gno
    }
    ciphertext = await seal(secret, { v: 1, wallet, evm: null, ...keys })
  } finally {
    secret.fill(0)
  }
  // A provider that gives another secret each time would make a copy nobody can open: it must open once before it is kept.
  step(`Once more with ${target.label}, to be sure it opens…`)
  const again = await prfSecret(rec, PRF_SALT, 'Bitcoin or Gno', true)
  try {
    const back = await open(again, ciphertext, wallet)
    if (back.btc !== keys.btc || back.gno !== keys.gno) throw new Error('The saved copy does not match. Nothing was saved.')
  } finally {
    again.fill(0)
  }
  step('Confirm with this device to save it…')
  const at = Date.now()
  const v = { forKey: target.publicKey, ciphertext, btc: !!keys.btc, gno: !!keys.gno }
  // The server builds the same text (service/passkey-vault.service.ts).
  const text = ['klyro/backup-passkey/v1', 'save', wallet, at, v.forKey, v.btc, v.gno, v.ciphertext].join('\n')
  await call('PUT', path(wallet), { ...v, at, publicKey: holder.publicKey, assertion: assertionWire(await signChallenge(holder, sha256(utf8ToBytes(text)))) }, true)
}
