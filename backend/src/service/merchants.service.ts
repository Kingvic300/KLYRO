/** The business directory: search, registration and staff review. */
import { PERMISSIONS } from './admin/roles'
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, notFound, unauthorized } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { stellarAddress } from './stellar/actions'
import { CATEGORIES, verifiedMerchants, view } from './stellar/merchants'

@Injectable()
export class MerchantsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getMerchants(ipHash: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `mer:l:${ipHash}`, 60, 60)
    const q = query(z.object({ q: z.string().max(60).optional(), category: z.enum(CATEGORIES).optional() }))
    const { rows } = await ctx.db.query(
      `select * from merchants where status = 'verified' and ($1::text is null or name ilike '%' || $1 || '%') and ($2::text is null or category = $2) order by name limit 100`,
      [q.q ?? null, q.category ?? null],
    )
    return { items: rows.map(view) }
  }

  async getMerchantsLookup(ipHash: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `mer:k:${ipHash}`, 120, 60)
    const q = query(z.object({ address: stellarAddress }))
    const m = (await verifiedMerchants(ctx, [q.address])).get(q.address)
    return { merchant: m ?? null }
  }

  /** A Klyro account registers itself (or another address it controls) as a business. */
  async postAccountsByAddressMerchant(wallet: string, body: Reader) {
    const ctx = this.ctx
    const owner = wallet
    const i = body(z.object({
        name: z.string().trim().min(2).max(60),
        address: stellarAddress.optional(),
        category: z.enum(CATEGORIES),
        website: z.string().url().max(200).optional(),
        logoUrl: z.string().url().max(300).refine((u) => u.startsWith('https://'), 'must be https').optional(),
      }),
    )
    const address = i.address ?? owner
    try {
      await ctx.db.query(`insert into merchants (id, owner, address, name, category, website, logo_url) values ($1,$2,$3,$4,$5,$6,$7)`, [`mer_${randomToken(8)}`, owner, address, i.name, i.category, i.website ?? null, i.logoUrl ?? null])
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ApiError(409, 'merchant_exists', 'That address is already registered as a merchant.')
      throw e
    }
    return { ok: true, status: 'pending' }
  }

  async getAccountsByAddressMerchant(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from merchants where owner = $1 order by created_at desc', [wallet])
    return { items: rows.map((m) => ({ ...view(m), status: m.status, note: m.note })) }
  }

  async postAdminMerchantsByIdReview(id: string, authorizationH: string | undefined, body: Reader) {
    const ctx = this.ctx
    const { staffOf } = await import('./admin/admin')
    const who = await staffOf(ctx, authorizationH)
    if (!who) throw unauthorized('Staff only.')
    if (!PERMISSIONS[who.role].includes('review')) throw new ApiError(403, 'forbidden', `Your role (${who.role}) cannot review merchants.`)
    const i = body(z.object({ approve: z.boolean(), note: z.string().max(200).optional() }))
    const { rowCount } = await ctx.db.query(`update merchants set status = $2, note = $3 where id = $1`, [id, i.approve ? 'verified' : 'rejected', i.note ?? null])
    if (!rowCount) throw notFound()
    return { ok: true }
  }
}
