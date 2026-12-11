/**
 * Klyro Connect: lets other apps use Klyro accounts.
 *
 *   Developer dashboard (signed-in Klyro account): apps, API keys (shown once, stored hashed),
 *   allowed origins for the popup, webhook URL, metered usage and a bill estimate.
 *   Server API (x-klyro-key): payment requests that notify the app's webhook, message
 *   verification. The popup flow (/connect in the web app) handles connect, pay, sign and
 *   session requests; it only answers origins the app registered.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { bad } from '../../exception/errors'
import { sha256 } from '../../utils/encoding'
import { stellarNet } from '../stellar/net'

/**
 * Pricing, charged from the developer's prepaid USDC balance: each app gets 500 free calls a month,
 * then $0.002 a call; payments from Klyro users to an app pay 0.5%. Naira collections and payouts
 * pay their fee inside the payment instead. The API stops when the balance can't pay the next call.
 */
/**
 * What a developer app pays Klyro: a flat fee for each transaction made through it (TX_METRICS) and a
 * share of payments to it. API calls are free (rate limited, not billed).
 */
export const PRICING = { usdPerTransaction: 0.01, paymentFeeBps: 50 }
export const TX_METRICS = ['payment', 'naira_order', 'naira_payout', 'klyro_payout'] as const

/** Transactions made through the app this month (UTC). */
export const monthTransactions = async (ctx: Ctx, appId: string) =>
  Number(
    (await ctx.db.query(`select coalesce(sum(count), 0) as n from dev_usage where app_id = $1 and metric = any($2) and day >= date_trunc('month', now() at time zone 'utc')::date`, [appId, TX_METRICS])).rows[0].n,
  )

export const monthCalls = async (ctx: Ctx, appId: string) =>
  Number(
    (await ctx.db.query(`select coalesce(sum(count), 0) as n from dev_usage where app_id = $1 and metric = 'call' and day >= date_trunc('month', now() at time zone 'utc')::date`, [appId])).rows[0].n,
  )

/** Takes `usd` from the app owner's prepaid balance (it may go below zero on payment fees). */
async function charge(ctx: Ctx, appId: string, usd: number) {
  if (!(usd > 0)) return
  await ctx.db.query(
    `insert into dev_balances (owner, usd) select owner, -$2::numeric from dev_apps where id = $1
     on conflict (owner) do update set usd = dev_balances.usd - $2::numeric, updated_at = now()`,
    [appId, usd],
  )
}

/** The developer's prepaid balance in dollars (0 when they never topped up). */
export async function devBalance(ctx: Ctx, owner: string) {
  return Number((await ctx.db.query('select usd from dev_balances where owner = $1', [owner])).rows[0]?.usd ?? 0)
}

export const hashKey = (k: string) => createHash('sha256').update(k).digest('hex')
export const origin = z.string().regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, 'an origin like https://game.example')

/** `feeTaken`: a payment whose fee already came out of the payment itself (counted for volume, not charged). */
export async function meter(ctx: Ctx, appId: string, metric: string, amount = 0, opts: { feeTaken?: boolean } = {}) {
  await ctx.db.query(
    `insert into dev_usage (app_id, day, metric, count, amount) values ($1, (now() at time zone 'utc')::date, $2, 1, $3)
     on conflict (app_id, day, metric) do update set count = dev_usage.count + 1, amount = dev_usage.amount + excluded.amount`,
    [appId, metric, amount],
  )
  // Charged: each transaction made through the app (counted by the server when it happens, never on the
  // app's or the popup's word), plus the share of a payment whose fee didn't come out of it. Calls and
  // other metrics only describe use for the dashboard.
  if (!(TX_METRICS as readonly string[]).includes(metric)) return
  const share = metric === 'payment' && !opts.feeTaken ? (amount * PRICING.paymentFeeBps) / 10_000 : 0
  await charge(ctx, appId, PRICING.usdPerTransaction + share)
}

/** The app an API key belongs to (set by ConnectKeyGuard). */
export type DevApp = { id: string; owner: string; webhook_url: string | null; webhook_secret: string; scope?: 'full' | 'read' }

/** The message a Klyro account signs for an app: bound to the app, so it can't be replayed elsewhere. */
export const messageChallenge = (appId: string, message: string) => sha256(`KLYRO_MESSAGE_V1\napp:${appId}\n${message}`)

/** A G settlement address must hold a USDC trustline, or USDC can't reach it. A Klyro wallet (C) always can. */
export async function checkSettlement(ctx: Ctx, address: string) {
  if (address.startsWith('C')) return
  const n = stellarNet(ctx)
  if (!n) return
  const horizon = n.name === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'
  const r = await ctx.fetch(`${horizon}/accounts/${address}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (!r?.ok) throw bad('That Stellar account does not exist yet. Fund it and add a USDC trustline first.')
  const j = (await r.json()) as { balances?: { asset_code?: string; asset_issuer?: string }[] }
  if (!j.balances?.some((b) => b.asset_code === 'USDC' && b.asset_issuer === n.usdcIssuer)) throw bad('That account has no USDC trustline, so USDC payouts would fail. Add one first.')
}

/** Dashboard routes, mounted inside /v1/stellar behind the passkey sign-in. */

/** Public and API-key routes under /v1/connect. */

