import type { Ctx } from '../../configuration/context'
import { ApiError } from '../../exception/errors'

/** Refuses when Klyro staff have locked this wallet. */
export async function assertNotLocked(ctx: Ctx, address: string) {
  if ((await ctx.db.query('select 1 from wallet_locks where address = $1', [address])).rowCount) throw new ApiError(403, 'account_locked', 'This account is locked by Klyro. Contact support.')
}
