import { Injectable } from '@nestjs/common'
import { GnoJSONRPCProvider, GnoWallet } from '@gnolang/gno-js-client'
import { TransactionEndpoint } from '@gnolang/tm2-js-client'
import { fromBech32 } from '@cosmjs/encoding'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, unavailable } from '../exception/errors'

/** What one grant sends, and the balance below which a wallet may ask (ugnot). */
export const GNO_GRANT = 100_000
export const GNO_LOW = 50_000
const DAY = 86_400
const WEEK = 7 * DAY

export function isGnoAddress(value: string): boolean {
  try {
    const d = fromBech32(value, 90)
    return d.prefix === 'g' && d.data.length === 20
  } catch {
    return false
  }
}

/**
 * Klyro's Gno gas station. Gno has no paymaster and an empty account cannot submit anything, so a signed-in
 * wallet that is low on GNOT is sent a little. Addresses are free to make, so the limits are the protection:
 * one grant a week for each wallet and each address, and a daily total. Off unless GNO_SPONSOR_KEY is set.
 */
@Injectable()
export class GnoGasService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  config() {
    return { enabled: !!this.ctx.cfg.GNO_SPONSOR_KEY, amount: GNO_GRANT, below: GNO_LOW }
  }

  async grant(wallet: string, address: string) {
    const { GNO_SPONSOR_KEY: key, GNO_RPC_URL: rpc, GNO_GAS_DAILY_GRANTS: cap } = this.ctx.cfg
    if (!key) throw unavailable('Gas top-ups are not available.', 'not_configured')
    if (!isGnoAddress(address)) throw bad('That is not a Gno address.')

    const provider = await GnoJSONRPCProvider.create(rpc)
    if ((await provider.getBalance(address, 'ugnot')) >= GNO_LOW) throw bad('This wallet already has enough GNOT for fees.', 'not_needed')

    const claims: string[] = []
    const release = () => Promise.all(claims.map((c) => this.ctx.redis.del(c)))
    for (const claim of [`gno:gas:wallet:${wallet}`, `gno:gas:address:${address}`]) {
      if ((await this.ctx.redis.set(claim, '1', 'EX', WEEK, 'NX')) !== 'OK') {
        await release()
        throw new ApiError(429, 'already_granted', 'This wallet had a top-up in the last week.')
      }
      claims.push(claim)
    }
    const day = `gno:gas:day:${new Date().toISOString().slice(0, 10)}`
    const used = await this.ctx.redis.incr(day)
    await this.ctx.redis.expire(day, 2 * DAY)
    if (used > cap) {
      await release()
      throw new ApiError(429, 'daily_limit', "Today's top-ups are used up. Try again tomorrow.")
    }

    try {
      const sponsor = await GnoWallet.fromPrivateKey(Uint8Array.from(Buffer.from(key, 'hex')), { addressPrefix: 'g' })
      sponsor.connect(provider)
      const sent = await sponsor.transferFunds(address, new Map([['ugnot', GNO_GRANT]]), TransactionEndpoint.BROADCAST_TX_COMMIT, { gas_wanted: 3_000_000n, gas_fee: '5000ugnot' })
      return { hash: sent.hash, amount: GNO_GRANT }
    } catch (e) {
      // The daily count stays: a send that may have gone through must not free up more spending.
      await release()
      this.ctx.log.error({ err: e instanceof Error ? e.message : String(e) }, 'gno gas grant failed')
      throw unavailable('The top-up could not be sent. Try again in a moment.')
    }
  }
}
