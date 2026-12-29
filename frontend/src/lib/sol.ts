/**
 * The wallet's Solana account. Klyro holds no key: it is worked out on this device from the wallet's Bitcoin key, which itself
 * comes from the passkey, each time it is needed. So whatever opens the Bitcoin wallet opens this one too: a backup passkey's
 * copy, and a recovery code (or its two halves) that covers Bitcoin. Nothing new has to be saved to get it back.
 */
import { btcWalletKey } from './backupPasskey'
import { createBtcAddress } from './btc'
import type { PasskeyRecord } from './passkey'
import { btc, sol, type SolWallet } from './stellar'
import { buildSol, solAddressOf, solSeed, type SolInfo, type SolPlan } from './solTx'

/** One passkey prompt: `read` gets the wallet's Solana seed, which is wiped as soon as it returns. */
export async function withSolSeed<T>(passkey: PasskeyRecord, btcAddress: string, read: (seed: Uint8Array) => T): Promise<T> {
  const key = await btcWalletKey(passkey, btcAddress)
  const seed = solSeed(key)
  key.fill(0)
  try {
    return read(seed)
  } finally {
    seed.fill(0)
  }
}

/** Makes the wallet's Solana address, and its Bitcoin one first when it has none: that is the key both come from. */
export async function makeSolWallet(wallet: string, passkey: PasskeyRecord): Promise<SolWallet> {
  let from = (await btc.get(wallet)).address
  // The address is kept only after the same passkey has given it twice (createBtcAddress).
  if (!from) from = (await btc.register(wallet, await createBtcAddress(passkey))).address
  if (!from) throw new Error('Your Bitcoin wallet, which the Solana one is made from, could not be made.')
  return sol.register(wallet, await withSolSeed(passkey, from, solAddressOf))
}

/** Where a sent transaction stands. `expired`: it can never go through now, so nothing left the wallet. */
export type SolState = 'pending' | 'done' | 'failed' | 'expired'

/** Sends signed bytes and waits. They are sent again while the network has not taken them: the same transaction can only happen once. */
export async function deliver(tx: { tx: string; id: string }, info: SolInfo, broadcast: (tx: string) => Promise<unknown>, onSigned?: (id: string) => void): Promise<'done' | 'pending'> {
  // Only a clear no stops here. With no answer it may be on its way, and the network is asked.
  await broadcast(tx.tx).catch((e: { status?: number; code?: string }) => {
    if ((e.status && e.status < 500) || e.code === 'chain_paused' || e.code === 'sol_off') throw e
  })
  onSigned?.(tx.id)
  for (let i = 1; i <= 30; i++) {
    await new Promise((r) => setTimeout(r, 3_000))
    const s = await sol.status(tx.id, info.lastValidBlockHeight).catch(() => null)
    if (s?.state === 'done') return 'done'
    if (s?.state === 'failed') throw new Error('Solana refused the payment. Only the network fee was taken.')
    if (s?.state === 'expired') throw new Error('Solana was too busy and did not take it. Nothing left your wallet. Try again.')
    if (i % 3 === 0) await broadcast(tx.tx).catch(() => {})
  }
  return 'pending'
}

export async function sendSol(wallet: string, passkey: PasskeyRecord, info: SolInfo, plan: SolPlan, to: string, onSigned?: (id: string) => void) {
  const from = (await btc.get(wallet)).address
  if (!from) throw new Error('Your Bitcoin wallet, which opens the Solana one, could not be read. Try again.')
  const built = await withSolSeed(passkey, from, (seed) => buildSol(seed, info, plan, to))
  return { id: built.id, state: await deliver(built, info, (tx) => sol.broadcast(wallet, tx), onSigned) }
}
