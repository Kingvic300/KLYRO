/**
 * Claim links on Sui, in the same form as Slush's own (/claim#$key), so one opens in Klyro or in Slush. The key after the # is never
 * sent to a server. The first claim empties the link on Sui, so it can only ever be claimed once.
 */
import { fromB64 } from './bytes'
import { StellarError, sui } from './stellar'

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const lib = () => import('@klyro/sdk/verify/sui')

/** A fresh link: its public address, and the secret that goes in the URL. */
export async function newSuiLink() {
  const k = (await lib()).suiLinkKey()
  return { key: k.address, secret: toB64(k.secret) }
}

export const suiClaimUrl = (secret: string) => `${location.origin}/claim#$${secret}`
export const slushUrl = (secret: string) => `https://my.slush.app/claim#$${secret}`

/** The secret in a claim URL's fragment, or null when it isn't one of these. Some chat apps encode the $ or drop the last =. */
export function readSuiFragment(hash: string): string | null {
  const m = /^#(?:\$|%24)([A-Za-z0-9+/_-]{43})(?:=|%3D)?$/i.exec(hash)
  return m ? `${m[1]!.replace(/-/g, '+').replace(/_/g, '/')}=` : null
}

export const linkAddress = async (secret: string) => (await lib()).suiLinkKey(fromB64(secret)).address

/** Claims everything in the link to `to`. Checked here first: the money can only go to that address. */
export async function claimSui(secret: string, to: string) {
  const { suiLinkKey, checkSuiClaim } = await lib()
  const k = suiLinkKey(fromB64(secret))
  const [p, cfg] = await Promise.all([sui.claimPrepare(k.address, to), sui.config()])
  const bytes = fromB64(p.txBytes)
  try {
    checkSuiClaim({ txBytes: bytes, sender: k.address, link: k.address, to, network: cfg.network as 'mainnet' | 'testnet' })
  } catch (e) {
    throw new StellarError((e as Error).message, 'payload_mismatch', 400)
  }
  return sui.claimSubmit(k.address, p.id, await k.sign(bytes))
}
