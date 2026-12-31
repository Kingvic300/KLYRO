/**
 * Signing a payment. The server prepares it; this phone works out for itself what the signature would allow, and refuses to ask for
 * a fingerprint unless that is exactly what was asked for plus Klyro's capped fee. The check is the web app's: sdk/src/verify-stellar.ts.
 */
import { checkStellarPayload } from '@klyro/sdk/verify/stellar'
import { fromB64url } from '@klyro/web/bytes'
import { KlyroError } from './api'
import { MAINNET_FEE_COLLECTOR } from './config'
import { klyro, type NetworkConfig } from './klyro'
import { signChallenge, type Assertion } from './passkey'
import type { Prepared, Sent, StellarAction } from './types'

/** Throws unless signing `p` does exactly `action`. */
export function checkPrepared(p: Prepared, account: string, action: StellarAction, cfg: NetworkConfig) {
  if (!p.payload || !p.entry) throw new KlyroError('This payment can’t be checked on this phone. Update Klyro and try again.', 'unverifiable', 400)
  if (!cfg.network) throw new KlyroError('Payments are not available right now.', 'unavailable', 503)
  try {
    return checkStellarPayload({
      entry: p.entry,
      payload: fromB64url(p.payload.replace(/\+/g, '-').replace(/\//g, '_')),
      account,
      action,
      network: cfg.network,
      // On testnet the server may name it: a testnet signature is worth nothing on mainnet.
      feeCollector: cfg.network === 'mainnet' ? MAINNET_FEE_COLLECTOR : (cfg.paymaster ?? null),
      validUntil: p.validUntil,
      ...(cfg.network === 'testnet' && cfg.usdcIssuer ? { usdcIssuer: cfg.usdcIssuer } : {}),
    })
  } catch (e) {
    throw new KlyroError((e as Error).message, 'payload_mismatch', 400)
  }
}

/** Signs now. The returned function sends it, so a payment can wait out its undo window. */
export async function signPrepared(p: Prepared, who: { address: string; publicKey: string; credentialId: string }, action: StellarAction): Promise<() => Promise<Sent>> {
  if (p.blocked || !p.id || !p.payload) throw new KlyroError('This was blocked.', 'blocked', 400)
  checkPrepared(p, who.address, action, await klyro.config())
  const a: Assertion = await signChallenge(fromB64url(p.payload.replace(/\+/g, '-').replace(/\//g, '_')), who.credentialId)
  return () => klyro.submit(p.id!, who.publicKey, a)
}
