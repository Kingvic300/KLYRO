/** The wallet's Gno address, made on a phone from the passkey and kept here so every device shows it. Klyro never has its key. */
import { Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, notFound } from '../exception/errors'
import { SEND_FEE } from '../gateway/gno-transfer'
import { deskPrice } from './gno-desk.service'
import { isGnoAddress } from './gno-gas.service'
import { identityOf } from './identity.service'

/** The most Klyro's fee may come to, in ugnot, whatever the price says. The phone refuses more. */
const GNO_FEE_CAP = 1_000_000n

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

  /** Klyro's fee on a GNOT send, for the phone to add as a second payment in the same transaction. Null when no (valid) address is set. */
  async sendFee(): Promise<{ fee: { address: string; ugnot: string } | null }> {
    const address = this.ctx.cfg.GNO_FEE_ADDRESS
    if (!address) return { fee: null }
    if (!isGnoAddress(address)) {
      this.ctx.log.error('GNO_FEE_ADDRESS is not a g1… address: no fee is taken on GNOT sends')
      return { fee: null }
    }
    const share = SEND_FEE / 2n
    const price = await deskPrice(this.ctx).catch(() => null)
    const least = price ? BigInt(Math.ceil((this.ctx.cfg.EVM_FEE_MIN_USD / price) * 1e6)) : 0n
    const ugnot = least > share ? least : share
    return { fee: { address, ugnot: (ugnot < GNO_FEE_CAP ? ugnot : GNO_FEE_CAP).toString() } }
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
