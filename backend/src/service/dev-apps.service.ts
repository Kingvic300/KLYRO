/** A developer's Klyro Connect apps: keys, allowed origins, webhooks and usage. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { stellarAddress, muxed } from './stellar/actions'
import { safeWebhookUrl } from './stellar/webhooks'
import { PRICING, checkSettlement, hashKey, monthCalls, monthTransactions, origin, TX_METRICS } from './connect/connect'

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

  async putAccountsByAddressAppsById(id: string, wallet: string, body: Reader) {
    const ctx = this.ctx
    const { own } = helpers(ctx)
    const a = await own(id, wallet)
    const i = body(z.object({ name: z.string().trim().min(2).max(60).optional(), origins: z.array(origin).max(10).optional(), webhookUrl: z.string().url().max(500).nullable().optional(), settlementAddress: stellarAddress.nullable().optional(), feePaidBy: z.enum(['merchant', 'payer']).optional() }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
    if (i.settlementAddress) await checkSettlement(ctx, i.settlementAddress)
    if (i.settlementAddress !== undefined) await ctx.db.query('update dev_apps set settlement_address = $2 where id = $1', [a.id, i.settlementAddress])
    if (i.feePaidBy) await ctx.db.query('update dev_apps set fee_paid_by = $2 where id = $1', [a.id, i.feePaidBy])
    await ctx.db.query('update dev_apps set name = coalesce($2, name), origins = coalesce($3, origins), webhook_url = case when $5 then $4 else webhook_url end where id = $1', [
      a.id,
      i.name ?? null,
      i.origins ?? null,
      i.webhookUrl ?? null,
      i.webhookUrl !== undefined,
    ])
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
    await ctx.db.query(`update webhook_deliveries set secret = $2 where secret = $1 and status = 'pending'`, [a.webhook_secret, secret])
    return { webhookSecret: secret }
  }

  async deleteAccountsByAddressAppsById(id: string, wallet: string) {
    const ctx = this.ctx
    const { own } = helpers(ctx)
    const a = await own(id, wallet)
    await ctx.db.query('update dev_apps set revoked_at = now() where id = $1', [a.id])
    return { ok: true }
  }

  /** Prepaid balance: what's left, where to top up (deposit account + this developer's memo), usage this month. */
  async getAccountsByAddressDeveloperBilling(wallet: string) {
    const ctx = this.ctx
    const owner = wallet
    const { depositAccount } = await import('./stellar/deposits')
    const kp = depositAccount(ctx)
    const { rows } = await ctx.db.query(
      `insert into dev_balances (owner) values ($1) on conflict (owner) do update set owner = excluded.owner returning usd, topup_memo::text as memo`,
      [owner],
    )
    const apps = await ctx.db.query(`select id, name from dev_apps where owner = $1 and revoked_at is null order by created_at`, [owner])
    const usage = await Promise.all(apps.rows.map(async (a) => ({ id: a.id, name: a.name, callsThisMonth: await monthCalls(ctx, a.id), transactionsThisMonth: await monthTransactions(ctx, a.id) })))
    const topups = await ctx.db.query('select usd, tx_hash, created_at from dev_topups where owner = $1 order by created_at desc limit 20', [owner])
    return ({
      balanceUsd: Number(rows[0].usd),
      topUp: kp ? { address: kp.publicKey(), memo: rows[0].memo, muxed: muxed(kp.publicKey(), rows[0].memo), asset: 'USDC' } : null,
      pricing: PRICING,
      apps: usage,
      topups: topups.rows.map((t) => ({ usd: Number(t.usd), tx: t.tx_hash, at: t.created_at })),
    })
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
    const estimate = transactions * PRICING.usdPerTransaction + (volume * PRICING.paymentFeeBps) / 10_000
    return { days: rows.map((x) => ({ day: new Date(x.day).toISOString().slice(0, 10), metric: x.metric, count: Number(x.count), amount: Number(x.amount) })), month: { calls, transactions, paymentVolumeUsd: volume, estimateUsd: Math.round(estimate * 100) / 100 }, pricing: PRICING }
  }
}
