/** Klyro's percentage on a bridge paid straight from the wallet's Sui account: what it is, and which Sui payments owe it. */
import type { Ctx } from '../../configuration/context'

/** STELLAR_BRIDGE_FEE_BPS of `units`, rounded up, in the coin paid. */
export const walletBridgeFee = (ctx: Ctx, units: bigint) => (units * BigInt(ctx.cfg.STELLAR_BRIDGE_FEE_BPS) + 9_999n) / 10_000n

/** Does paying `to` pay a bridge order this wallet opened from its Sui account? */
export async function paysBridge(ctx: Ctx, wallet: string, to: string, asset: string): Promise<boolean> {
  const { rowCount } = await ctx.db.query(
    `select 1 from bridge_orders where address = $1 and origin_chain = 'sui' and lower(deposit_address) = lower($2) and asset = $3 and status = 'awaiting_deposit' limit 1`,
    [wallet, to, asset],
  )
  return !!rowCount
}
