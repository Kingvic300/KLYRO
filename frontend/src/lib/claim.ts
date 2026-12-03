/**
 * Claim links: send money to whoever opens a link first.
 *
 * Nothing leaves the sender's wallet when the link is made. The wallet gives a fresh session key
 * an allowance of exactly the link's amount, until the link expires, for any recipient. The link
 * carries that key's secret in its #fragment, which browsers never send to a server. The first
 * person to claim spends the whole allowance to their own address, so anyone after them finds it
 * used up. The sender can cancel (revoke the key) at any time before that.
 */
import { secretBytes, sessionPublicKey, sessionState, stellar, StellarError, submitWithSession, type Sent } from './stellar'
import type { ClaimLink } from './store'

export function claimUrl(sender: string, l: Pick<ClaimLink, 'secret' | 'note'>) {
  const f = new URLSearchParams({ a: sender, k: l.secret })
  if (l.note) f.set('n', l.note)
  return `${location.origin}/claim#${f}`
}

export interface ClaimFragment {
  sender: string
  secret: string
  note: string | null
}

export function readClaimFragment(hash: string): ClaimFragment | null {
  const f = new URLSearchParams(hash.replace(/^#/, ''))
  const sender = f.get('a') ?? ''
  const secret = f.get('k') ?? ''
  if (!/^C[A-Z2-7]{55}$|^G[A-Z2-7]{55}$/.test(sender) || !/^S[A-Z2-7]{55}$/.test(secret)) return null
  return { sender, secret, note: f.get('n')?.slice(0, 80) ?? null }
}

export type ClaimStatus =
  | { state: 'open'; asset: string; amount: string; expiresAt: number }
  | { state: 'claimed' | 'expired' | 'cancelled' }

/** What is left on a link: open (with the amount), already claimed, expired or cancelled. */
export async function claimStatus(sender: string, key: string): Promise<ClaimStatus> {
  try {
    const s = await sessionState(sender, key)
    if (s.expiresAt * 1000 <= Date.now()) return { state: 'expired' }
    const left = Number(s.limit) - Number(s.spent)
    if (left <= 0) return { state: 'claimed' }
    return { state: 'open', asset: s.asset, amount: String(Number(left.toFixed(7))), expiresAt: s.expiresAt }
  } catch (e) {
    // A revoked key no longer exists on the contract.
    if (e instanceof StellarError && e.status === 404) return { state: 'cancelled' }
    throw e
  }
}

/** Sends what is left on the link to `to`, signed with the link's key. Klyro pays the fee. */
export async function claim(sender: string, secret: string, to: string): Promise<Sent & { amount: string; asset: string }> {
  const key = sessionPublicKey(secret)
  const st = await claimStatus(sender, key)
  if (st.state === 'claimed') throw new StellarError('Someone already claimed this link.', 'claimed', 409)
  if (st.state === 'expired') throw new StellarError('This link has expired.', 'expired', 410)
  if (st.state !== 'open') throw new StellarError('The sender cancelled this link.', 'cancelled', 410)
  if (to === sender) throw new StellarError('This link came from your own wallet. Cancel it from Pay instead.', 'own_link', 400)
  const p = await stellar.prepare(sender, { type: 'transfer', asset: st.asset, to, amount: st.amount }, undefined, 'sponsored')
  if (p.blocked) throw new StellarError(p.preview.risks.find((r) => r.level === 'block')?.explain ?? 'This claim was refused.', 'blocked', 400)
  const sent = await submitWithSession(p, key, secretBytes(secret))
  return { ...sent, amount: st.amount, asset: st.asset }
}
