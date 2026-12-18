/** Klyro's Gno gas station: one free GNOT top-up for each wallet, so a new one can pay its first network fees. */
import { Injectable } from '@nestjs/common'
import { fromBech32 } from '@cosmjs/encoding'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, unavailable } from '../exception/errors'
import { broadcast, readTransfer, signTransfer, ugnotOf } from '../gateway/gno-transfer'

/** What the top-up sends, and the balance below which a wallet may ask (ugnot). */
export const GNO_GRANT = 100_000
export const GNO_LOW = 50_000
const DAY = 86_400
/** Gno includes a transaction within seconds. One it still does not know after this long never got in. */
const LOST_MS = 2 * 60_000
const SENDING = 'gno:gas:sending'

type Grant = { wallet: string; gno_tx: string; created_at: Date; done_at: Date | null }

export function isGnoAddress(value: string): boolean {
  try {
    const d = fromBech32(value, 90)
    return d.prefix === 'g' && d.data.length === 20
  } catch {
    return false
  }
}

const used = () => new ApiError(409, 'already_granted', 'This wallet has had its free top-up. Receive some GNOT to pay for fees.')
const onItsWay = () => unavailable('Your top-up is on its way. Check your balance in a minute.', 'pending')

/**
 * Gno has no paymaster and an empty account cannot submit anything, so a signed-in wallet that is low on GNOT is
 * sent a little. Klyro pays for starting an account and not for fees after that, so it happens once for each wallet
 * and each Gno address. Wallets are free to make, so there is a daily total too. Off unless GNO_SPONSOR_KEY is set.
 */
@Injectable()
export class GnoGasService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  config() {
    return { enabled: !!this.ctx.cfg.GNO_SPONSOR_KEY, amount: GNO_GRANT, below: GNO_LOW }
  }

  /** Whether this wallet can still have its top-up. */
  async status(wallet: string) {
    if (!this.ctx.cfg.GNO_SPONSOR_KEY) return { available: false }
    const { rows } = await this.ctx.db.query<Grant>('select * from gno_gas_grants where wallet = $1', [wallet])
    return { available: !rows[0] || (!rows[0].done_at && Date.now() - rows[0].created_at.getTime() > LOST_MS) }
  }

  async grant(wallet: string, address: string) {
    const { ctx } = this
    const { GNO_SPONSOR_KEY: key, GNO_GAS_DAILY_GRANTS: cap } = ctx.cfg
    if (!key) throw unavailable('Gas top-ups are not available.', 'not_configured')
    if (!isGnoAddress(address)) throw bad('That is not a Gno address.')

    // One at a time: two sends signed together would use the same sequence number.
    if ((await ctx.redis.set(SENDING, '1', 'EX', 90, 'NX')) !== 'OK') throw unavailable('Klyro is sending another top-up. Try again in a moment.')
    try {
      const { rows } = await ctx.db.query<Grant>('select * from gno_gas_grants where wallet = $1 or gno_address = $2', [wallet, address])
      for (const g of rows) await this.settle(g)
      if ((await ugnotOf(ctx, address)) >= BigInt(GNO_LOW)) throw bad('This wallet already has enough GNOT for fees.', 'not_needed')

      const day = `gno:gas:day:${new Date().toISOString().slice(0, 10)}`
      const count = await ctx.redis.incr(day)
      await ctx.redis.expire(day, 2 * DAY)
      if (count > cap) throw new ApiError(429, 'daily_limit', "Today's top-ups are used up. Try again tomorrow.")

      const signed = await signTransfer(ctx, key, address, BigInt(GNO_GRANT), '')
      await ctx.db.query('insert into gno_gas_grants (wallet, gno_address, ugnot, gno_tx) values ($1, $2, $3, $4)', [wallet, address, GNO_GRANT, signed.hash])
      const complaint = await broadcast(ctx, signed.raw)
      for (let i = 0; i < 8; i++) {
        const t = await readTransfer(ctx, signed.hash).catch(() => 'unknown' as const)
        if (t === 'refused') {
          await this.forget(signed.hash)
          throw new Error('Gno refused the top-up')
        }
        if (t !== 'unknown') {
          await this.done(signed.hash)
          return { hash: signed.hash, amount: GNO_GRANT }
        }
        await new Promise((r) => setTimeout(r, 2_000))
      }
      // Unknown is not failed: the row stays, and the next request reads the chain again before sending anything.
      ctx.log.warn({ hash: signed.hash, complaint }, 'gno gas grant not seen on chain yet')
      throw onItsWay()
    } catch (e) {
      if (e instanceof ApiError) throw e
      ctx.log.error({ err: e instanceof Error ? e.message : String(e) }, 'gno gas grant failed')
      throw unavailable('The top-up could not be sent. Try again in a moment.')
    } finally {
      await ctx.redis.del(SENDING)
    }
  }

  /** Returns only when an earlier top-up certainly did not arrive, after forgetting it. */
  private async settle(g: Grant) {
    if (g.done_at) throw used()
    const t = await readTransfer(this.ctx, g.gno_tx)
    if (t === 'unknown' && Date.now() - g.created_at.getTime() < LOST_MS) throw onItsWay()
    if (t !== 'unknown' && t !== 'refused') {
      await this.done(g.gno_tx)
      throw used()
    }
    await this.forget(g.gno_tx)
  }

  private done = (hash: string) => this.ctx.db.query('update gno_gas_grants set done_at = now() where gno_tx = $1', [hash])
  private forget = (hash: string) => this.ctx.db.query('delete from gno_gas_grants where gno_tx = $1 and done_at is null', [hash])
}
