/** A developer's Klyro Connect apps: keys, allowed origins, webhooks and usage. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { assertConfirmed } from './auth/confirmed'
import { stellarAddress } from './stellar/actions'
import { event } from './stellar/events'
import { safeWebhookUrl } from './stellar/webhooks'
import { problemsOf } from './connect/problems'
import { listDeliveries, sendAgain } from './connect/deliveries'
import { PRICING, checkSettlement, hashKey, monthCalls, monthTransactions, origin, TX_METRICS } from './connect/connect'

/** Orders that may still move somebody's money, or be paid any minute. */
async function openOrders(ctx: Ctx, id: string) {
  const { rows } = await ctx.db.query(
    `select (select count(*) from onramp_orders where app_id = $1 and (status in ('processing', 'received', 'refunding') or (status = 'awaiting_payment' and expires_at > now() - interval '30 minutes')
                or (status = 'delivered' and dest_asset is not null and app_final_at is null and updated_at > now() - interval '3 days')))
          + (select count(*) from cashout_orders where app_id = $1 and status in ('awaiting_deposit', 'deposited', 'processing', 'refund_due', 'refunding'))
          + (select count(*) from klyro_payouts where app_id = $1 and (status = 'delivering' or (status = 'awaiting_deposit' and expires_at > now())))
          + (select count(*) from bill_orders where app_id = $1 and (status in ('paid', 'failed') or (status = 'awaiting_payment' and expires_at > now())))
          + (select count(*) from app_swaps where app_id = $1 and status in ('awaiting_deposit', 'processing', 'incomplete'))
          + (select count(*) from app_schedules where app_id = $1 and (status = 'active' or (status = 'awaiting_approval' and approve_by > now())))
          + (select count(*) from app_receives where app_id = $1 and (status = 'confirming' or (status = 'awaiting_payment' and expires_at > now()))) as n`,
    [id],
  )
  return Number(rows[0].n)
}

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
const own = async (id: string, owner: string) => {
  const { rows } = await ctx.db.query('select * from dev_apps where id = $1 and owner = $2 and revoked_at is null', [id, owner])
  if (!rows[0]) throw notFound('No such app.')
  return rows[0]
}
const view = (a: Record<string, any>) => ({ id: a.id, name: a.name, origins: a.origins, keyPrefix: a.key_prefix, webhookUrl: a.webhook_url, settlementAddress: a.settlement_address ?? a.owner, feePaidBy: a.fee_paid_by ?? 'merchant', readKeyPrefix: a.read_key_prefix ?? null, createdAt: a.created_at })
  return { own, view }
}

@Injectable()
export class DevAppsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getAccountsByAddressApps(wallet: string) {
    const ctx = this.ctx
    const { view } = helpers(ctx)
    const { rows } = await ctx.db.query('select * from dev_apps where owner = $1 and revoked_at is null order by created_at', [wallet])
    return { items: rows.map(view), pricing: PRICING }
  }

  async postAccountsByAddressApps(wallet: string, body: Reader) {
    const ctx = this.ctx
    const owner = wallet
    // Developer access is by invitation: apply, get approved, enter the invite code.
    const { isDeveloper } = await import('./connect/access')
    if (!(await isDeveloper(ctx, owner))) throw new ApiError(403, 'developer_access_required', 'Developer access is by invitation. Apply at /developers/apply, then enter your invite code in the developer console.')
    await rateLimit(ctx.redis, `apps:${owner}`, 10, 86_400)
    const i = body(z.object({ name: z.string().trim().min(2).max(60), origins: z.array(origin).max(10).default([]), webhookUrl: z.string().url().max(500).optional() }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
    const id = `app_${randomToken(9)}`
    const key = `klyro_${ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'live' : 'test'}_${randomToken(24)}`
    const secret = `whsec_${randomToken(24)}`
    await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_url, webhook_secret) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, owner, i.name, i.origins, hashKey(key), key.slice(0, 14), i.webhookUrl ?? null, secret])
    return { id, apiKey: key, webhookSecret: secret }
  }

  async putAccountsByAddressAppsById(id: string, wallet: string, authorization: string | undefined, body: Reader) {
    const ctx = this.ctx
    const { own } = helpers(ctx)
    const a = await own(id, wallet)
    const i = body(z.object({ name: z.string().trim().min(2).max(60).optional(), origins: z.array(origin).max(10).optional(), webhookUrl: z.string().url().max(500).nullable().optional(), settlementAddress: stellarAddress.nullable().optional(), feePaidBy: z.enum(['merchant', 'payer']).optional() }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
    if (i.settlementAddress !== undefined && i.settlementAddress !== a.settlement_address) {
      // Money follows this address, so an old sign-in is not enough: the passkey must have been used just now.
      await assertConfirmed(ctx, authorization)
      if (i.settlementAddress) await checkSettlement(ctx, i.settlementAddress)
      await ctx.db.query('update dev_apps set settlement_address = $2 where id = $1', [a.id, i.settlementAddress])
      await event(ctx, { address: wallet, kind: 'app_payout_address', title: `Payout address changed for ${a.name}`, detail: { app: a.id, from: a.settlement_address, to: i.settlementAddress } })
    }
    if (i.feePaidBy) await ctx.db.query('update dev_apps set fee_paid_by = $2 where id = $1', [a.id, i.feePaidBy])
    await ctx.db.query('update dev_apps set name = coalesce($2, name), origins = coalesce($3, origins), webhook_url = case when $5 then $4 else webhook_url end where id = $1', [
      a.id,
      i.name ?? null,
      i.origins ?? null,
      i.webhookUrl ?? null,
      i.webhookUrl !== undefined,
    ])
    // Webhooks that have not got through yet follow the new address.
    if (i.webhookUrl) await ctx.db.query(`update webhook_deliveries set url = $2 where app_id = $1 and status <> 'delivered' and url <> $2`, [a.id, i.webhookUrl])
    return { ok: true }
  }

  async postAccountsByAddressAppsByIdRotate(id: string, wallet: string) {
    const ctx = this.ctx
    const { own } = helpers(ctx)
    const a = await own(id, wallet)
    const key = `klyro_${ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'live' : 'test'}_${randomToken(24)}`
    await ctx.db.query('update dev_apps set key_hash = $2, key_prefix = $3 where id = $1', [a.id, hashKey(key), key.slice(0, 14)])
    return { apiKey: key }
  }

  /** A new read-only API key (GET calls only), replacing any earlier one. Shown once. */
  async postAccountsByAddressAppsByIdReadKey(id: string, wallet: string) {
    const ctx = this.ctx
    const a = await helpers(ctx).own(id, wallet)
    const key = `klyro_${ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'live' : 'test'}_ro_${randomToken(24)}`
    await ctx.db.query('update dev_apps set read_key_hash = $2, read_key_prefix = $3 where id = $1', [a.id, hashKey(key), key.slice(0, 17)])
    return { apiKey: key }
  }

  async deleteAccountsByAddressAppsByIdReadKey(id: string, wallet: string) {
    const ctx = this.ctx
    const a = await helpers(ctx).own(id, wallet)
    await ctx.db.query('update dev_apps set read_key_hash = null, read_key_prefix = null where id = $1', [a.id])
    return { ok: true }
  }

  /** The webhook secret, for the owner: Klyro keeps it to sign webhooks, so it can be shown again. */
  async getAccountsByAddressAppsByIdWebhookSecret(id: string, wallet: string) {
    const ctx = this.ctx
    const a = await helpers(ctx).own(id, wallet)
    await rateLimit(ctx.redis, `whsec:${wallet}`, 30, 3600)
    return { webhookSecret: a.webhook_secret as string }
  }

  /** A new webhook secret. Webhooks still waiting to go out, and open payment requests, are signed with it from now on. */
  async postAccountsByAddressAppsByIdWebhookSecretRotate(id: string, wallet: string) {
    const ctx = this.ctx
    const a = await helpers(ctx).own(id, wallet)
    const secret = `whsec_${randomToken(24)}`
    await ctx.db.query('update dev_apps set webhook_secret = $2 where id = $1', [a.id, secret])
    await ctx.db.query(`update payment_requests set webhook_secret = $2 where app_id = $1 and webhook_secret is not null and status in ('open', 'pending')`, [a.id, secret])
    await ctx.db.query(`update webhook_deliveries set secret = $2 where secret = $1 and status <> 'delivered'`, [a.webhook_secret, secret])
    return { webhookSecret: secret }
  }

  async deleteAccountsByAddressAppsById(id: string, wallet: string) {
    const ctx = this.ctx
    const { own } = helpers(ctx)
    const a = await own(id, wallet)
    const open = await openOrders(ctx, a.id)
    if (open) throw new ApiError(409, 'orders_open', `${a.name} has ${open} order${open === 1 ? '' : 's'} still open, so customers' money may be on its way. Wait for ${open === 1 ? 'it' : 'them'} to finish, or cancel ${open === 1 ? 'it' : 'them'}. To stop calls now, replace the API key.`)
    await ctx.db.query('update dev_apps set revoked_at = now() where id = $1', [a.id])
    return { ok: true }
  }

  /** What Klyro sent this app's server, newest first. */
  async getAccountsByAddressAppsByIdWebhooks(id: string, wallet: string, query: Reader) {
    const q = query(z.object({ failed: z.enum(['0', '1']).optional(), before: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }))
    const a = await helpers(this.ctx).own(id, wallet)
    return listDeliveries(this.ctx, a.id, { failed: q.failed === '1', before: q.before, limit: q.limit })
  }

  /** Sends one undelivered webhook again, or (without an id) every one Klyro gave up on. */
  async postAccountsByAddressAppsByIdWebhooksResend(id: string, wallet: string, body: Reader) {
    const a = await helpers(this.ctx).own(id, wallet)
    if (!a.webhook_url) throw bad('Add a webhook URL first.')
    await rateLimit(this.ctx.redis, `whre:${a.id}`, 120, 3600)
    const i = body(z.object({ delivery: z.string().regex(/^\d{1,18}$/).optional() }))
    return sendAgain(this.ctx, a.id, i.delivery)
  }

  /** Payouts that keep expiring unpaid, and the calls Klyro refused this week. */
  async getAccountsByAddressAppsByIdProblems(id: string, wallet: string) {
    const a = await helpers(this.ctx).own(id, wallet)
    return problemsOf(this.ctx, a.id)
  }

  /** What Klyro takes, and how much each app was used this month. */
  async getAccountsByAddressDeveloperBilling(owner: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query(`select id, name from dev_apps where owner = $1 and revoked_at is null order by created_at`, [owner])
    const apps = await Promise.all(rows.map(async (a) => ({ id: a.id, name: a.name, callsThisMonth: await monthCalls(ctx, a.id), transactionsThisMonth: await monthTransactions(ctx, a.id) })))
    return {
      pricing: { ...PRICING, nairaInFeeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, nairaOutFeeBps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS },
      apps,
      // For console pages opened before 2026-12-24, which still read them. There is no balance any more.
      balanceUsd: 0,
      topUp: null,
      topups: [],
    }
  }

  async getAccountsByAddressAppsByIdUsage(id: string, wallet: string) {
    const ctx = this.ctx
    const { own } = helpers(ctx)
    const a = await own(id, wallet)
    const { rows } = await ctx.db.query(`select day, metric, count, amount from dev_usage where app_id = $1 and day > (now() at time zone 'utc')::date - 31 order by day`, [a.id])
    const month = rows.filter((x) => new Date(x.day).getUTCMonth() === new Date().getUTCMonth())
    const calls = month.filter((x) => x.metric === 'call').reduce((s, x) => s + Number(x.count), 0)
    const volume = month.filter((x) => x.metric === 'payment').reduce((s, x) => s + Number(x.amount), 0)
    const transactions = month.filter((x) => (TX_METRICS as readonly string[]).includes(x.metric)).reduce((s, x) => s + Number(x.count), 0)
    const sum = (metric: string) => month.filter((x) => x.metric === metric).reduce((n, x) => n + Number(x.amount), 0)
    // An estimate: a payment whose payer couldn't carry the fee paid none.
    const estimate = (volume * PRICING.paymentFeeBps + sum('naira_order') * ctx.cfg.STELLAR_ONRAMP_FEE_BPS + sum('naira_payout') * ctx.cfg.STELLAR_CASHOUT_FEE_BPS) / 10_000
    return { days: rows.map((x) => ({ day: new Date(x.day).toISOString().slice(0, 10), metric: x.metric, count: Number(x.count), amount: Number(x.amount) })), month: { calls, transactions, paymentVolumeUsd: volume, estimateUsd: Math.round(estimate * 100) / 100 }, pricing: PRICING }
  }
}
