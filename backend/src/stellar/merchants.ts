/**
 * Merchant registry. A business registers the Stellar address it is paid at; Klyro staff verify
 * it. Paying a verified merchant shows its name and badge instead of a raw address, and the
 * risk checks treat it as known. Unverified or rejected entries are never shown to payers.
 */
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, notFound, unauthorized } from '../lib/errors'
import { body, query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { randomToken, safeEqual } from '../lib/encoding'
import { stellarAddress } from './actions'

export interface Merchant {
  id: string
  name: string
  address: string
  category: string
  website: string | null
  logoUrl: string | null
}
const view = (m: Record<string, any>): Merchant => ({ id: m.id, name: m.name, address: m.address, category: m.category, website: m.website, logoUrl: m.logo_url })

/** Verified merchants among these addresses. */
export async function verifiedMerchants(ctx: Ctx, addresses: string[]) {
  if (!addresses.length) return new Map<string, Merchant>()
  const { rows } = await ctx.db.query(`select * from merchants where status = 'verified' and address = any($1)`, [addresses])
  return new Map(rows.map((m) => [m.address as string, view(m)]))
}

export const CATEGORIES = ['food', 'retail', 'transport', 'services', 'education', 'health', 'utilities', 'online', 'other'] as const

export function merchantRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Hono<{ Variables: { stellarAddress: string; ipHash: string } }>()

  r.get('/merchants', async (c) => {
    await rateLimit(ctx.redis, `mer:l:${c.get('ipHash')}`, 60, 60)
    const q = query(c, z.object({ q: z.string().max(60).optional(), category: z.enum(CATEGORIES).optional() }))
    const { rows } = await ctx.db.query(
      `select * from merchants where status = 'verified' and ($1::text is null or name ilike '%' || $1 || '%') and ($2::text is null or category = $2) order by name limit 100`,
      [q.q ?? null, q.category ?? null],
    )
    return c.json({ items: rows.map(view) })
  })

  r.get('/merchants/lookup', async (c) => {
    await rateLimit(ctx.redis, `mer:k:${c.get('ipHash')}`, 120, 60)
    const q = query(c, z.object({ address: stellarAddress }))
    const m = (await verifiedMerchants(ctx, [q.address])).get(q.address)
    return c.json({ merchant: m ?? null })
  })

  /** A Klyro account registers itself (or another address it controls) as a business. */
  r.post('/accounts/:address/merchant', requireStellar, async (c) => {
    const owner = c.get('stellarAddress')
    const i = await body(
      c,
      z.object({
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
    return c.json({ ok: true, status: 'pending' }, 201)
  })

  r.get('/accounts/:address/merchant', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from merchants where owner = $1 order by created_at desc', [c.get('stellarAddress')])
    return c.json({ items: rows.map((m) => ({ ...view(m), status: m.status, note: m.note })) })
  })

  r.post('/admin/merchants/:id/review', async (c) => {
    const t = ctx.cfg.ADMIN_TOKEN
    const got = (c.req.header('authorization') ?? '').replace(/^Bearer /, '')
    if (!t || !safeEqual(new TextEncoder().encode(got), new TextEncoder().encode(t))) throw unauthorized('Admin only.')
    const i = await body(c, z.object({ approve: z.boolean(), note: z.string().max(200).optional() }))
    const { rowCount } = await ctx.db.query(`update merchants set status = $2, note = $3 where id = $1`, [c.req.param('id'), i.approve ? 'verified' : 'rejected', i.note ?? null])
    if (!rowCount) throw notFound()
    return c.json({ ok: true })
  })
  return r
}
