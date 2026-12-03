import { Injectable } from '@nestjs/common'
import { rateLimit } from '../utils/ratelimit'
import { ApiError } from '../exception/errors'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { bad, notFound, unauthorized } from '../exception/errors'
import { TIERS, dob, eleven, hash, lookup, matches, name, norm, tierOf } from './stellar/kyc'
import { event } from './stellar/events'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const record = (address: string, title: string, detail?: unknown, status?: 'confirmed' | 'failed') => event(ctx, { address, kind: 'kyc', title, detail, status })

  const view = async (address: string) => {
    const k = await tierOf(ctx, address)
    const tier = k?.tier ?? 0
    return {
      tier,
      tiers: TIERS.map((t) => ({ ...t, perTxNgn: Math.round(t.perTxUsd * ctx.cfg.NGN_PER_USD), dailyNgn: Math.round(t.dailyUsd * ctx.cfg.NGN_PER_USD) })),
      name: k?.first_name ? `${k.first_name} ${k.last_name}` : null,
      nin: k?.nin_last4 ? { last4: k.nin_last4, at: k.nin_at } : null,
      bvn: k?.bvn_last4 ? { last4: k.bvn_last4, at: k.bvn_at } : null,
      tier3: { status: k?.tier3_status ?? 'none', note: k?.tier3_note ?? null },
      provider: ctx.cfg.KYC_PROVIDER,
    }
  }
  return { record, view }
}

@Injectable()
export class KycService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getAccountsByAddressKyc(wallet: string) {
    const ctx = this.ctx
    const { view } = helpers(ctx)
    return await view(wallet)
  }

  async postAccountsByAddressKycAddress(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, view } = helpers(ctx)
    const address = wallet
    const i = body(z.object({
        street: z.string().trim().min(3).max(120),
        city: z.string().trim().min(2).max(60),
        state: z.string().trim().min(2).max(40),
        idType: z.enum(['drivers_licence', 'international_passport', 'voters_card']),
        idNumber: z.string().trim().regex(/^[A-Z0-9-]{6,20}$/i),
      }),
    )
    const k = await tierOf(ctx, address)
    if ((k?.tier ?? 0) < 2) throw bad('Verify your BVN first.', 'tier_order')
    if (k.tier3_status === 'pending') throw bad('Your address is already being reviewed.', 'pending')
    await ctx.db.query(`update kyc set address_json = $2, id_type = $3, id_last4 = $4, tier3_status = 'pending', tier3_note = null, updated_at = now() where address = $1`, [
      address,
      JSON.stringify({ street: i.street, city: i.city, state: i.state }),
      i.idType,
      i.idNumber.slice(-4),
    ])
    await record(address, 'Address and ID sent for Tier 3 review', { idType: i.idType })
    return await view(address)
  }

  /** Tier 3 review (staff). Bearer ADMIN_TOKEN. */
  async postAdminKycByAddressReview(addressParam: string, authorizationH: string | undefined, body: Reader) {
    const ctx = this.ctx
    const { record } = helpers(ctx)
    const { staffOf } = await import('./admin/admin')
    if (!(await staffOf(ctx, authorizationH))) throw unauthorized('Staff only.')
    const i = body(z.object({ approve: z.boolean(), note: z.string().max(200).optional() }))
    const address = addressParam
    const { rowCount } = await ctx.db.query(
      `update kyc set tier3_status = $2, tier = case when $2 = 'approved' then 3 else tier end, tier3_note = $3, updated_at = now() where address = $1 and tier3_status = 'pending'`,
      [address, i.approve ? 'approved' : 'rejected', i.note ?? null],
    )
    if (!rowCount) throw notFound('No pending review for that account.')
    await record(address, i.approve ? 'Tier 3 approved' : 'Tier 3 review declined', { note: i.note ?? null }, i.approve ? 'confirmed' : 'failed')
    return { ok: true }
  }

  /** Checks a NIN (tier 1) or BVN (tier 2) against the name and date of birth entered. */
  async verify(kind: 'nin' | 'bvn', wallet: string, body: Reader) {
    const ctx = this.ctx
    const { view, record } = helpers(ctx)
    const address = wallet
    await rateLimit(ctx.redis, `kyc:${address}`, 5, 3600)
    const i = body(z.object({ number: eleven, firstName: name, lastName: name, dob }))
    const k = await tierOf(ctx, address)
    if (kind === 'bvn' && (k?.tier ?? 0) < 1) throw bad('Verify your NIN first.', 'tier_order')
    const id = await lookup(ctx, kind, i.number)
    if (!id || !matches(id, i.firstName, i.lastName, i.dob)) {
      await record(address, `${kind.toUpperCase()} verification failed`, { last4: i.number.slice(-4) }, 'failed')
      throw new ApiError(422, 'kyc_mismatch', `That ${kind.toUpperCase()} does not match the name and date of birth you entered.`)
    }
    if (k?.first_name && kind === 'bvn' && (norm(k.first_name) !== norm(i.firstName) || norm(k.last_name) !== norm(i.lastName))) throw new ApiError(422, 'kyc_mismatch', 'The BVN name must match the name on your NIN.')
    const h = hash(ctx, kind, i.number)
    try {
      await ctx.db.query(
        `insert into kyc (address, tier, first_name, last_name, dob, ${kind}_hash, ${kind}_last4, ${kind}_at) values ($1, $2, $3, $4, $5, $6, $7, now())
         on conflict (address) do update set tier = greatest(kyc.tier, excluded.tier), first_name = coalesce(kyc.first_name, excluded.first_name), last_name = coalesce(kyc.last_name, excluded.last_name),
           dob = coalesce(kyc.dob, excluded.dob), ${kind}_hash = excluded.${kind}_hash, ${kind}_last4 = excluded.${kind}_last4, ${kind}_at = now(), updated_at = now()`,
        [address, kind === 'nin' ? 1 : 2, i.firstName, i.lastName, i.dob, h, i.number.slice(-4)],
      )
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ApiError(409, 'kyc_in_use', `That ${kind.toUpperCase()} already verifies another Klyro account.`)
      throw e
    }
    await record(address, `${kind.toUpperCase()} verified: now ${TIERS[kind === 'nin' ? 1 : 2].name}`, { last4: i.number.slice(-4) })
    return view(address)
  }
}
