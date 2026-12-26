/**
 * Claim links on Base, Monad and the other EVM networks (/claim#e.<key>). The key after the # is never sent to a server. The money waits
 * in a wallet of the link's own, and the first claim empties it, so it can only ever be claimed once.
 */
import { fromB64 } from './bytes'
import { evmLinks, StellarError, type EvmLinkInfo } from './stellar'

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const lib = () => import('@klyro/sdk/verify/evm')

/** A fresh link: its public address, and the secret that goes in the URL. */
export async function newEvmLink() {
  const k = (await lib()).evmLinkKey()
  return { key: k.address, secret: toB64(k.secret) }
}

export const evmClaimUrl = (secret: string) => `${location.origin}/claim#e.${secret.replace(/\+/g, '-').replace(/\//g, '_').replace(/=$/, '')}`

/** The secret in a claim URL's fragment, or null when it isn't one of these. */
export function readEvmFragment(hash: string): string | null {
  const m = /^#e\.([A-Za-z0-9_-]{43})$/.exec(hash)
  return m ? `${m[1]!.replace(/-/g, '+').replace(/_/g, '/')}=` : null
}

export const evmLinkOf = async (secret: string) => evmLinks.get((await lib()).evmLinkKey(fromB64(secret)).address)

/** Claims everything in the link to `to`. Checked here first: the money can only go to that address, and all of it. */
export async function claimEvm(secret: string, l: EvmLinkInfo, to: string) {
  const { evmLinkKey, checkEvmClaim } = await lib()
  const k = evmLinkKey(fromB64(secret))
  const p = await evmLinks.claimPrepare(k.address, to)
  try {
    checkEvmClaim({ op: p.op, chainId: l.chainId, challenge: p.challenge, key: k.address, owner: l.owner, asset: l.asset, amount: l.amount, usdc: l.usdc, to })
  } catch (e) {
    throw new StellarError((e as Error).message, 'payload_mismatch', 400)
  }
  return evmLinks.claimSubmit(k.address, p.id, await k.sign(p.challenge))
}
