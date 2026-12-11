/**
 * The wallet's Sui account: a Sui multisig of the wallet's passkeys, read from its Stellar contract
 * (the same list each device reads from a public Stellar node before signing). Before this, a wallet's
 * Sui address was the native address of the passkey it was created with: that "legacy" address stays
 * readable so its funds can be moved over.
 */
import { suiMultisig } from '@klyro/sdk/verify/sui'
import type { Ctx } from '../../configuration/context'
import { balances, suiAddress, type SuiNet } from '../../gateway/sui'
import { identityOf } from '../identity.service'
import { stellarNet } from '../stellar/net'
import { readAccount } from '../stellar/state'

/** The wallet's passkeys on Stellar (65-byte keys), as its contract holds them. */
export async function walletPasskeys(ctx: Ctx, wallet: string): Promise<Uint8Array[]> {
  const n = stellarNet(ctx)
  if (!n) return []
  const st = await readAccount(n, wallet)
  return st.passkeys.map((k) => new Uint8Array(Buffer.from(k, 'base64')))
}

/** The shared Sui account of a wallet, recorded as its Sui chain account (Buy delivers there). */
export async function suiHome(ctx: Ctx, n: SuiNet, wallet: string) {
  const keys = await walletPasskeys(ctx, wallet)
  if (!keys.length) return null
  const ms = suiMultisig(keys)
  const who = await identityOf(ctx, wallet)
  if (who) {
    await ctx.db.query(`update chain_accounts set address = $4, updated_at = now() where identity_id = $1 and chain = $2 and network = $3 and address <> $4`, [who.id, 'sui', n.name, ms.address])
  }
  const legacy = who ? suiAddress(new Uint8Array(who.publicKey)) : null
  return { address: ms.address, members: ms.devices, legacy: legacy && legacy !== ms.address ? legacy : null }
}

/** For the app: the shared account, its members, its balances, and what is left at the legacy address. */
export async function suiHomeView(ctx: Ctx, n: SuiNet, wallet: string) {
  const h = await suiHome(ctx, n, wallet)
  if (!h) return null
  const [bal, old] = await Promise.all([balances(n, h.address), h.legacy ? balances(n, h.legacy) : null])
  const left = old && (Number(old.SUI) > 0 || Number(old.USDC) > 0) ? { address: h.legacy!, balances: old } : null
  return { address: h.address, members: h.members.map((k) => Buffer.from(k).toString('base64')), balances: bal, legacy: left }
}
