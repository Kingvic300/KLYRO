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
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { unavailable } from '../../exception/errors'
import { usdPrice } from '../../gateway/market'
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

export async function lookup(ctx: Ctx, kind: 'nin' | 'bvn', number: string): Promise<Identity | null> {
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
export const norm = (s: string) => s.normalize('NFKD').replace(/[^a-z]/gi, '').toLowerCase()
export function matches(id: Identity, first: string, last: string, dob: string) {
  if (id.firstName === '*') return true
  const names = [norm(id.firstName), norm(id.lastName)]
  return names.includes(norm(first)) && names.includes(norm(last)) && (!id.dob || id.dob === dob)
}
export const hash = (ctx: Ctx, kind: string, n: string) => createHmac('sha256', ctx.cfg.KYC_HASH_SECRET).update(`${kind}:${n}`).digest('hex')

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

export const name = z.string().trim().min(1).max(60)
export const dob = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export const eleven = z.string().regex(/^\d{11}$/, 'must be 11 digits')

