import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { stellarNet } from './stellar/net'
import { customerRef, onrampOff, onrampRate, openOrder, publicOrder, refresh, verifyCustomer } from './stellar/onramp'
import { event } from './stellar/events'
import { hash, TIERS } from './stellar/kyc'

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
    const why = onrampOff(ctx)
    if (why) return ({ enabled: false, reason: why, rate: null, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, feeMaxUsdc: ctx.cfg.STELLAR_ONRAMP_FEE_MAX_USDC, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_MAX_NGN })
    const rate = await onrampRate(ctx).catch(() => null)
    return { enabled: true, rate, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, feeMaxUsdc: ctx.cfg.STELLAR_ONRAMP_FEE_MAX_USDC, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_MAX_NGN }
  }

  async getAccountsByAddressOnrampCustomer(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select first_name, last_name, email, phone, verified_at from linq_customers where address = $1', [wallet])
    const x = rows[0]
    return { customer: x ? { firstName: x.first_name, lastName: x.last_name, email: x.email, phone: x.phone, verified: !!x.verified_at } : null }
  }

  async postAccountsByAddressOnrampCustomer(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    await rateLimit(ctx.redis, `onramp:kyc:${address}`, 5, 3600)
    const i = body(z.object({
        firstName: z.string().trim().min(1).max(60),
        lastName: z.string().trim().min(1).max(60),
        email: z.string().trim().email().max(120),
        phone: z.string().trim().regex(/^(\+?234|0)[789][01]\d{8}$/, 'Use a Nigerian phone number, e.g. 08012345678.'),
        nin: z.string().regex(/^\d{11}$/, 'A NIN is 11 digits.'),
      }),
    )
    // One NIN raises one Klyro account's tier: refuse before Linq sees it if another account holds it.
    const ninHash = hash(ctx, 'nin', i.nin)
    const taken = (await ctx.db.query('select 1 from kyc where nin_hash = $1 and address <> $2', [ninHash, address])).rowCount
    if (taken) throw new ApiError(409, 'kyc_in_use', 'That NIN already verifies another Klyro account.')
    const ref = customerRef(address)
    await ctx.db.query(
      `insert into linq_customers (address, customer_ref, first_name, last_name, email, phone) values ($1,$2,$3,$4,$5,$6)
       on conflict (address) do update set first_name = $3, last_name = $4, email = $5, phone = $6, updated_at = now()`,
      [address, ref, i.firstName, i.lastName, i.email, i.phone],
    )
    await verifyCustomer(ctx, ref, i, i.nin)
    await ctx.db.query('update linq_customers set verified_at = now(), updated_at = now() where address = $1', [address])
    // Linq checked the NIN against the name: that is Tier 1, the same as a NIN checked through KYC.
    let tierUp = true
    try {
      await ctx.db.query(
        `insert into kyc (address, tier, first_name, last_name, nin_hash, nin_last4, nin_at) values ($1, 1, $2, $3, $4, $5, now())
         on conflict (address) do update set tier = greatest(kyc.tier, 1), first_name = coalesce(kyc.first_name, excluded.first_name), last_name = coalesce(kyc.last_name, excluded.last_name),
           nin_hash = coalesce(kyc.nin_hash, excluded.nin_hash), nin_last4 = coalesce(kyc.nin_last4, excluded.nin_last4), nin_at = coalesce(kyc.nin_at, now()), updated_at = now()`,
        [address, i.firstName, i.lastName, ninHash, i.nin.slice(-4)],
      )
    } catch (e) {
      // Another account took this NIN between the check and now: Linq is verified, the tier stays.
      if ((e as { code?: string }).code !== '23505') throw e
      tierUp = false
    }
    await record(address, tierUp ? `NIN verified with Linq: now at least ${TIERS[1].name}` : 'NIN verified for buying with naira', {})
    return { verified: true }
  }

  async postAccountsByAddressOnramp(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    const n = stellarNet(ctx)!
    await rateLimit(ctx.redis, `onramp:q:${address}`, 10, 3600)
    const i = body(z.object({ amountNgn: z.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_MAX_NGN) }))
    const cust = (await ctx.db.query('select customer_ref, verified_at from linq_customers where address = $1', [address])).rows[0]
    if (!cust?.verified_at) throw new ApiError(400, 'customer_not_verified', 'Verify your NIN before buying with naira.')
    void n
    const row = await openOrder(ctx, { linqRef: cust.customer_ref, amountNgn: i.amountNgn, deliverTo: address })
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
