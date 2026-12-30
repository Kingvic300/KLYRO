/**
 * Bitcoin, Solana and Gno.land wallets that make themselves. The sign-in prompt also returns the passkey's secrets for them
 * (lib/autoAsk.ts), so nobody is asked for anything more. An address is kept only once two separate sign-ins gave the same one:
 * a provider whose secret changes would make a wallet nobody could open again. Only addresses are saved, never a secret or a key.
 */
import { btcAddressOf, btcDevice, btcKeyFromPrf } from './btc'
import { gnoKeyFromPrf } from './gno'
import { gnoAddressOf } from './gnoChain'
import { gnoStoreKey, keepGnoAddress } from './gnoLite'
import { autoDone } from './autoAsk'
import { rememberOwnSolana } from './solanaWallet'
import { solAddressOf, solSeed } from './solTx'
import { btc, gnoWallet, sol } from './stellar'

export interface Addresses { btc: string; sol: string; gno: string }

/** The addresses these secrets give. Wipes the secrets and every key made from them. */
export function addressesFrom(secrets: { btc: Uint8Array; gno: Uint8Array }): Addresses {
  const b = btcKeyFromPrf(secrets.btc)
  const g = gnoKeyFromPrf(secrets.gno)
  const s = solSeed(b)
  try {
    return { btc: btcAddressOf(b), sol: solAddressOf(s), gno: gnoAddressOf(g) }
  } finally {
    for (const k of [secrets.btc, secrets.gno, b, g, s]) k.fill(0)
  }
}

const SEEN = (credentialId: string) => `klyro.auto.seen.${credentialId}`

/** What an earlier sign-in with this passkey gave. This one is kept for the next to be compared with. */
function seenBefore(credentialId: string, now: Addresses): Partial<Addresses> {
  let before: Partial<Addresses> = {}
  try {
    before = JSON.parse(localStorage.getItem(SEEN(credentialId)) ?? '{}') as Partial<Addresses>
    localStorage.setItem(SEEN(credentialId), JSON.stringify(now))
  } catch {
    /* storage blocked: never seen twice, so nothing is made by itself */
  }
  return before
}

/** A passkey just made: what it gives now, for its first sign-in to be compared with. Only some phones say so this early. */
export const noteNew = (credentialId: string, secrets: { btc: Uint8Array; gno: Uint8Array }) => void seenBefore(credentialId, addressesFrom(secrets))

/** Registers what this wallet lacks. An address it already has is never replaced: the server refuses that too. */
export async function makeWallets(wallet: string, credentialId: string, secrets: { btc: Uint8Array; gno: Uint8Array }): Promise<void> {
  const mine = addressesFrom(secrets)
  if (!btcDevice().ok) return
  const before = seenBefore(credentialId, mine)

  const bitcoin = async () => {
    let w = await btc.get(wallet)
    if (!w.enabled) return false
    if (!w.address) {
      if (before.btc !== mine.btc) return false
      w = await btc.register(wallet, mine.btc)
    }
    // Made by another passkey: the Solana wallet comes from that one's key, not this one's.
    if (w.address !== mine.btc) return true
    const s = await sol.get(wallet)
    if (!s.enabled) return false
    if (s.address) return true
    // The same Bitcoin address, registered earlier or seen twice, is the proof: both come from one key.
    const made = await sol.register(wallet, mine.sol)
    if (made.address) rememberOwnSolana(wallet, made.address)
    return !!made.address
  }
  const gno = async () => {
    if ((await gnoWallet.get(wallet)).address) return true
    // An address made here by hand that the server has not heard of yet: lib/gnoLite.ts sends it.
    if (localStorage.getItem(gnoStoreKey(credentialId))) return false
    if (before.gno !== mine.gno) return false
    await gnoWallet.register(wallet, mine.gno)
    keepGnoAddress(credentialId, mine.gno)
    return true
  }
  const done = await Promise.all([bitcoin().catch(() => false), gno().catch(() => false)])
  if (done.every(Boolean)) autoDone(wallet)
}
