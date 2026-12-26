/**
 * Paying someone's Stellar address with coins held on another network: who can be paid, checked before anything is signed.
 * The coins arrive at Klyro as USDC (bridge-in.ts), which passes them on to that address.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { baseAccount, recipientAddress } from './actions'
import { memoRequired } from './memo-required'
import type { StellarDeployment } from './net'
import { lookalike } from './risk'
import { accountExists, knownRecipients } from './wallet'

const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const

/** Can this address hold USDC? 'missing': no such account. null: Stellar did not answer, so nobody knows. */
export async function takesUsdc(ctx: Ctx, n: StellarDeployment, to: string): Promise<boolean | 'missing' | null> {
  // A contract holds any token without a trustline.
  if (to.startsWith('C')) return true
  const r = await ctx.fetch(`${HORIZON[n.name as 'mainnet' | 'testnet']}/accounts/${baseAccount(to)}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (r?.status === 404) return 'missing'
  if (!r?.ok) return null
  const j = (await r.json().catch(() => null)) as { balances?: { asset_code?: string; asset_issuer?: string; is_authorized?: boolean }[] } | null
  if (!j?.balances) return null
  return j.balances.some((b) => b.asset_code === 'USDC' && b.asset_issuer === n.usdcIssuer && b.is_authorized !== false)
}

/** Refuses a recipient who can't or shouldn't be paid. True when `wallet` has never paid them before. */
export async function checkPayTo(ctx: Ctx, n: StellarDeployment, wallet: string, to: string): Promise<boolean> {
  if (!recipientAddress.safeParse(to).success) throw bad('That is not a full, valid Stellar address.', 'bad_address')
  const base = baseAccount(to)
  if (base === wallet) throw bad('That is your own Klyro address. Use Swap to bring this money into your balance.', 'self')
  if (base === n.paymaster.publicKey() || to === n.usdcSac || to === n.xlmSac) throw bad('That address is not a person’s account. Money sent there would be lost.', 'bad_address')
  if (n.denylist.has(to) || n.denylist.has(base)) throw new ApiError(403, 'denylisted', "This address is on Klyro's list of addresses that steal funds. Nothing was sent.")
  const [known, memos, usdc, exists] = await Promise.all([knownRecipients(ctx, wallet), memoRequired(ctx, n, [to]), takesUsdc(ctx, n, to), to.startsWith('C') ? accountExists(n, to) : true])
  if (to in memos) throw bad(`${memos[to] || 'This address'} needs a memo, or your money can be lost. Copy the memo from the exchange's deposit page and add it.`, 'memo_required')
  if (usdc === null) throw unavailable('Could not check that Stellar address. Try again shortly.')
  if (usdc === 'missing' || !exists) throw bad('That address does not exist on Stellar yet. Check it with the person.', 'bad_address')
  if (!usdc) throw bad("That address can't take USDC yet. Its owner must turn on USDC in their wallet first, or you can send XLM from your Stellar balance.", 'no_trustline')
  if (known.has(to)) return false
  const like = lookalike(to, known)
  if (like) throw bad(`This address only looks like one you've paid (${like}). The middle is different, which is how scammers trick people. Get the address again from the person.`, 'lookalike')
  return true
}
