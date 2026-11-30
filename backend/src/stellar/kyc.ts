/**
 * KYC tiers, the way Nigerian banks and wallets tier accounts:
 *
 *   Tier 0  no ID            receive only
 *   Tier 1  NIN verified     small transfers
 *   Tier 2  BVN verified     higher limits
 *   Tier 3  address + ID     highest limits, after a manual review
 *
 * The relayer enforces the tier before it signs anything for the account (it pays every fee,
 * so nothing reaches the network through Klyro above the tier). The account's own on-chain
 * limits still apply on top. NIN and BVN are never stored, only a keyed hash and the last 4.
 */
import { createHmac } from 'node:crypto'
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound, unauthorized, unavailable } from '../lib/errors'
import { body } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { safeEqual } from '../lib/encoding'
import { usdPrice } from '../market/market'
import { tokenOf, type StellarAction } from './actions'
import type { StellarDeployment } from './net'
import type { Risk } from './risk'

export interface TierInfo {
  tier: number
  name: string
  requirement: string
  perTxUsd: number
  dailyUsd: number
}

export const TIERS: TierInfo[] = [
  { tier: 0, name: 'Tier 0', requirement: 'No ID yet', perTxUsd: 0, dailyUsd: 0 },
  { tier: 1, name: 'Tier 1', requirement: 'NIN', perTxUsd: 50, dailyUsd: 200 },
  { tier: 2, name: 'Tier 2', requirement: 'BVN', perTxUsd: 500, dailyUsd: 2_000 },
  { tier: 3, name: 'Tier 3', requirement: 'Address and government ID, reviewed', perTxUsd: 5_000, dailyUsd: 25_000 },
]

/* ---------------------------------------------------------------- identity provider */

interface Identity {
  firstName: string
  lastName: string
  dob: string | null
}

async function lookup(ctx: Ctx, kind: 'nin' | 'bvn', number: string): Promise<Identity | null> {
  if (ctx.cfg.KYC_PROVIDER === 'none') throw unavailable('Identity checks are not enabled on this deployment.', 'not_configured')
  if (ctx.cfg.KYC_PROVIDER === 'mock') {
    // Development: numbers starting 000 are "not found"; anything else matches the name given.
    return number.startsWith('000') ? null : { firstName: '*', lastName: '*', dob: null }
  }
  const path = kind === 'nin' ? `/api/v1/kyc/nin?nin=${number}` : `/api/v1/kyc/bvn/full?bvn=${number}`
  const r = await ctx.fetch(`${ctx.cfg.DOJAH_BASE_URL}${path}`, { headers: { AppId: ctx.cfg.DOJAH_APP_ID!, Authorization: ctx.cfg.DOJAH_SECRET_KEY! }, signal: AbortSignal.timeout(20_000) })
  if (r.status === 404 || r.status === 400) return null
  if (!r.ok) throw unavailable('The identity service is not answering. Try again shortly.', 'kyc_unavailable')
  const j = (await r.json()) as { entity?: { first_name?: string; last_name?: string; date_of_birth?: string } }
  const e = j.entity
  if (!e?.first_name || !e.last_name) return null
  return { firstName: e.first_name, lastName: e.last_name, dob: e.date_of_birth ? toIsoDate(e.date_of_birth) : null }
}

function toIsoDate(s: string) {
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}
const norm = (s: string) => s.normalize('NFKD').replace(/[^a-z]/gi, '').toLowerCase()
function matches(id: Identity, first: string, last: string, dob: string) {
  if (id.firstName === '*') return true
  const names = [norm(id.firstName), norm(id.lastName)]
  return names.includes(norm(first)) && names.includes(norm(last)) && (!id.dob || id.dob === dob)
}
const hash = (ctx: Ctx, kind: string, n: string) => createHmac('sha256', ctx.cfg.KYC_HASH_SECRET).update(`${kind}:${n}`).digest('hex')

/* ---------------------------------------------------------------- enforcement */

export async function tierOf(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query('select * from kyc where address = $1', [address])
  return rows[0] ?? null
}

/** USD sent through Klyro today (UTC), from the confirmed transfers on the timeline. */
async function sentTodayUsd(ctx: Ctx, n: StellarDeployment, address: string) {
  const { rows } = await ctx.db.query(
    `select detail->'effects' as effects from stellar_events where address = $1 and kind = 'transfer' and status = 'confirmed' and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
    [address],
  )
  let usd = 0
  for (const r of rows) for (const e of (r.effects ?? []) as { asset: string; delta: string }[]) usd += await usdValue(ctx, n, e.asset, e.delta.replace('-', ''))
  return usd
}

async function usdValue(ctx: Ctx, n: StellarDeployment, asset: string, amount: string) {
  const sym = tokenOf(n, asset).symbol
  if (sym === 'USDC') return Number(amount)
  if (sym === 'XLM') {
    const p = await usdPrice(ctx, 'stellar')
    if (p === null) throw unavailable('Cannot price XLM right now, so the tier limit cannot be checked. Try again shortly.', 'price_unavailable')
    return Number(amount) * p
  }
  return Number.POSITIVE_INFINITY // unknown tokens are not allowed below tier 3
}

/** Tier risks for an action. Only outgoing value is tiered; settings never are. */
export async function tierRisks(ctx: Ctx, n: StellarDeployment, address: string, a: StellarAction): Promise<Risk[]> {
  const transfers = a.type === 'transfer' ? [a] : a.type === 'batch' ? a.transfers : a.type === 'approve' ? [{ asset: a.asset, amount: a.amount }] : []
  if (!transfers.length || ctx.cfg.KYC_PROVIDER === 'none') return []
  const k = await tierOf(ctx, address)
  const t = TIERS[k?.tier ?? 0]
  const next = TIERS[t.tier + 1]
  const raise = next ? ` Verify your ${next.requirement} to reach ${next.name} (up to $${next.perTxUsd.toLocaleString()} per transfer, $${next.dailyUsd.toLocaleString()} a day).` : ''
  if (t.tier === 0) return [{ level: 'block', code: 'tier_0', title: 'Verify your NIN to send', explain: `Tier 0 accounts can receive but not send.${raise}` }]
  let total = 0
  for (const x of transfers) {
    const usd = await usdValue(ctx, n, x.asset, x.amount)
    if (!Number.isFinite(usd)) return [{ level: 'block', code: 'tier_token', title: 'This token needs Tier 3', explain: 'Only XLM and USDC can be sent below Tier 3.' }]
    if (usd > t.perTxUsd) return [{ level: 'block', code: 'tier_per_tx', title: `Over your ${t.name} limit`, explain: `${t.name} allows $${t.perTxUsd.toLocaleString()} per transfer; this is about $${usd.toFixed(2)}.${raise}` }]
    total += usd
  }
  const today = await sentTodayUsd(ctx, n, address)
  if (today + total > t.dailyUsd) return [{ level: 'block', code: 'tier_daily', title: `Over your ${t.name} daily limit`, explain: `You have sent about $${today.toFixed(2)} of $${t.dailyUsd.toLocaleString()} today.${raise}` }]
  return [{ level: 'info', code: 'tier_ok', title: `${t.name}: $${(t.dailyUsd - today - total).toFixed(2)} left today`, explain: `Your ${t.name} limits are $${t.perTxUsd.toLocaleString()} per transfer and $${t.dailyUsd.toLocaleString()} a day.` }]
}

/* ---------------------------------------------------------------- routes */

const name = z.string().trim().min(1).max(60)
const dob = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const eleven = z.string().regex(/^\d{11}$/, 'must be 11 digits')

export function kycRoutes(ctx: Ctx, requireStellar: MiddlewareHandler, record: (address: string, title: string, detail?: unknown, status?: 'confirmed' | 'failed') => Promise<void>) {
  const r = new Hono<{ Variables: { stellarAddress: string; ipHash: string } }>()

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

  r.get('/accounts/:address/kyc', requireStellar, async (c) => c.json(await view(c.get('stellarAddress'))))

  const verify = (kind: 'nin' | 'bvn') =>
    r.post(`/accounts/:address/kyc/${kind}`, requireStellar, async (c) => {
      const address = c.get('stellarAddress')
      await rateLimit(ctx.redis, `kyc:${address}`, 5, 3600)
      const i = await body(c, z.object({ number: eleven, firstName: name, lastName: name, dob }))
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
      return c.json(await view(address))
    })
  verify('nin')
  verify('bvn')

  r.post('/accounts/:address/kyc/address', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const i = await body(
      c,
      z.object({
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
    return c.json(await view(address))
  })

  /** Tier 3 review (staff). Bearer ADMIN_TOKEN. */
  r.post('/admin/kyc/:address/review', async (c) => {
    const t = ctx.cfg.ADMIN_TOKEN
    const got = (c.req.header('authorization') ?? '').replace(/^Bearer /, '')
    if (!t || !safeEqual(new TextEncoder().encode(got), new TextEncoder().encode(t))) throw unauthorized('Admin only.')
    const i = await body(c, z.object({ approve: z.boolean(), note: z.string().max(200).optional() }))
    const address = c.req.param('address')
    const { rowCount } = await ctx.db.query(
      `update kyc set tier3_status = $2, tier = case when $2 = 'approved' then 3 else tier end, tier3_note = $3, updated_at = now() where address = $1 and tier3_status = 'pending'`,
      [address, i.approve ? 'approved' : 'rejected', i.note ?? null],
    )
    if (!rowCount) throw notFound('No pending review for that account.')
    await record(address, i.approve ? 'Tier 3 approved' : 'Tier 3 review declined', { note: i.note ?? null }, i.approve ? 'confirmed' : 'failed')
    return c.json({ ok: true })
  })
  return r
}
