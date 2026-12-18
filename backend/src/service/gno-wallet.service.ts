/** The wallet's Gno address, made on a phone from the passkey and kept here so every device shows it. Klyro never has its key. */
import { Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, notFound } from '../exception/errors'
import { isGnoAddress } from './gno-gas.service'
import { identityOf } from './identity.service'

export async function gnoAddressOf(ctx: Ctx, identityId: string): Promise<string | null> {
  const { rows } = await ctx.db.query<{ address: string }>('select address from gno_wallets where identity_id = $1', [identityId])
  return rows[0]?.address ?? null
}

@Injectable()
export class GnoWalletService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async get(wallet: string) {
    const who = await identityOf(this.ctx, wallet)
    return { address: who ? await gnoAddressOf(this.ctx, who.id) : null }
  }

  /** Set once: the same address again is fine, a different one is refused, so a stolen sign-in cannot redirect deposits. */
  async register(wallet: string, address: string) {
    if (!isGnoAddress(address)) throw bad('That is not a Gno address.')
    const who = await identityOf(this.ctx, wallet)
    if (!who) throw notFound('No account for this wallet.')
    const { rows } = await this.ctx.db.query<{ address: string }>(
      'insert into gno_wallets (identity_id, address) values ($1, $2) on conflict (identity_id) do update set address = gno_wallets.address returning address',
      [who.id, address],
    )
    if (rows[0].address !== address) throw new ApiError(409, 'gno_address_set', 'This account already has a Gno address, and it cannot be changed.')
    return { address }
  }
}
