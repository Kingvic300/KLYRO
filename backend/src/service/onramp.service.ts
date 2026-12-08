import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { notFound, unavailable } from '../exception/errors'
import { paycrestPaused } from '../gateway/paycrest'
import { rateLimit } from '../utils/ratelimit'
import { loadProfile, onrampOff, onrampRate, openOrder, publicOrder, publicProfile, refresh, saveProfile } from './stellar/onramp'
import { profileFields } from './stellar/naira-fields'
import { event } from './stellar/events'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const record = (address: string, title: string, detail: unknown) => event(ctx, { address, kind: 'onramp', title, detail })

  const on = () => {
    const why = onrampOff(ctx)
    if (why) throw unavailable(why, 'onramp_off')
  }
  return { record, on }
}

@Injectable()
export class OnrampService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getOnrampOptions() {
    const ctx = this.ctx
    const why = onrampOff(ctx) ?? (await paycrestPaused(ctx))
    if (why) return { enabled: false, reason: why, rate: null, xlmRate: null, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.NAIRA_MIN_NGN, maxNgn: ctx.cfg.NAIRA_MAX_NGN }
    const rate = await onrampRate(ctx, { cached: true }).catch(() => null)
    // Paycrest sells stablecoins only: XLM can't be bought with naira until a swap step exists.
    return { enabled: true, rate, xlmRate: null, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.NAIRA_MIN_NGN, maxNgn: ctx.cfg.NAIRA_MAX_NGN }
  }

  async getAccountsByAddressOnrampCustomer(wallet: string) {
    return { customer: publicProfile(await loadProfile(this.ctx, wallet)) }
  }

  async postAccountsByAddressOnrampCustomer(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    await rateLimit(ctx.redis, `onramp:kyc:${address}`, 5, 3600)
    const i = body(profileFields)
    const p = await saveProfile(ctx, address, i)
    await record(address, `Naira details saved (${p.id_type} ••${p.id_last4})`, {})
    return { verified: true, customer: publicProfile(p) }
  }

  async postAccountsByAddressOnramp(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    await rateLimit(ctx.redis, `onramp:q:${address}`, 10, 3600)
    const i = body(z.object({ amountNgn: z.number().min(ctx.cfg.NAIRA_MIN_NGN).max(ctx.cfg.NAIRA_MAX_NGN), asset: z.literal('USDC').default('USDC') }))
    const row = await openOrder(ctx, { profileKey: address, amountNgn: i.amountNgn, deliverTo: address })
    await record(address, `Buying ${row.deliver_usdc} USDC with ₦${row.amount_ngn}`, { orderId: row.id })
    return { order: publicOrder(row) }
  }

  async getAccountsByAddressOnramp(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from onramp_orders where address = $1 and app_id is null order by created_at desc limit 50', [wallet])
    return { items: rows.map(publicOrder) }
  }

  async getAccountsByAddressOnrampById(id: string, wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from onramp_orders where id = $1 and address = $2 and app_id is null', [id, wallet])
    if (!rows[0]) throw notFound()
    const o = onrampOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return { order: publicOrder(o) }
  }
}
