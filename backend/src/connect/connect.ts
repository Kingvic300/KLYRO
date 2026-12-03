/**
 * Klyro Connect: lets other apps use Klyro accounts.
 *
 *   Developer dashboard (signed-in Klyro account): apps, API keys (shown once, stored hashed),
 *   allowed origins for the popup, webhook URL, metered usage and a bill estimate.
 *   Server API (x-klyro-key): payment requests that notify the app's webhook, message
 *   verification. The popup flow (/connect in the web app) handles connect, pay, sign and
 *   session requests; it only answers origins the app registered.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { ApiError, bad, notFound, unauthorized, unavailable } from '../lib/errors'
import { body, query, b64Field } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { b64url, decodeB64, randomToken, sha256 } from '../lib/encoding'
import { verifyAssertion } from '../auth/webauthn'
import { stellarAddress, amount as amountField, fromUnits, muxed, toUnits } from '../stellar/actions'
import { safeWebhookUrl } from '../stellar/webhooks'
import { stellarNet } from '../stellar/net'
import { readAccount } from '../stellar/state'
import { uncompressed } from '../stellar/core'

/**
 * Pricing, charged from the developer's prepaid USDC balance: each app gets 500 free calls a month,
 * then $0.002 a call; payments from Klyro users to an app pay 0.5%. Naira collections and payouts
 * pay their fee inside the payment instead. The API stops when the balance can't pay the next call.
 */
export const PRICING = { freeCallsPerMonth: 500, usdPer1kCalls: 2, paymentFeeBps: 50 }
const USD_PER_CALL = PRICING.usdPer1kCalls / 1000

const monthCalls = async (ctx: Ctx, appId: string) =>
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

const hashKey = (k: string) => createHash('sha256').update(k).digest('hex')
const origin = z.string().regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, 'an origin like https://game.example')

export async function meter(ctx: Ctx, appId: string, metric: string, amount = 0) {
  await ctx.db.query(
    `insert into dev_usage (app_id, day, metric, count, amount) values ($1, (now() at time zone 'utc')::date, $2, 1, $3)
     on conflict (app_id, day, metric) do update set count = dev_usage.count + 1, amount = dev_usage.amount + excluded.amount`,
    [appId, metric, amount],
  )
  // Charged: every API call ('call', counted once per request by the key check) and payments to the app.
  // Other metrics only describe the call for the dashboard.
  if (metric === 'payment') return charge(ctx, appId, (amount * PRICING.paymentFeeBps) / 10_000)
  if (metric === 'call' && (await monthCalls(ctx, appId)) > PRICING.freeCallsPerMonth) await charge(ctx, appId, USD_PER_CALL)
}

/** The message a Klyro account signs for an app: bound to the app, so it can't be replayed elsewhere. */
export const messageChallenge = (appId: string, message: string) => sha256(`KLYRO_MESSAGE_V1\napp:${appId}\n${message}`)

type AEnv = Env & { Variables: Env['Variables'] & { stellarAddress: string; devApp: { id: string; owner: string; webhook_url: string | null; webhook_secret: string } } }

/** A G settlement address must hold a USDC trustline, or USDC can't reach it. A Klyro wallet (C) always can. */
async function checkSettlement(ctx: Ctx, address: string) {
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
export function devAppRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Router<AEnv>()
  const own = async (id: string, owner: string) => {
    const { rows } = await ctx.db.query('select * from dev_apps where id = $1 and owner = $2 and revoked_at is null', [id, owner])
    if (!rows[0]) throw notFound('No such app.')
    return rows[0]
  }
  const view = (a: Record<string, any>) => ({ id: a.id, name: a.name, origins: a.origins, keyPrefix: a.key_prefix, webhookUrl: a.webhook_url, settlementAddress: a.settlement_address ?? a.owner, createdAt: a.created_at })

  r.get('/accounts/:address/apps', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from dev_apps where owner = $1 and revoked_at is null order by created_at', [c.get('stellarAddress')])
    return c.json({ items: rows.map(view), pricing: PRICING })
  })

  r.post('/accounts/:address/apps', requireStellar, async (c) => {
    const owner = c.get('stellarAddress')
    // Developer access is by invitation: apply, get approved, enter the invite code.
    const { isDeveloper } = await import('./access')
    if (!(await isDeveloper(ctx, owner))) throw new ApiError(403, 'developer_access_required', 'Developer access is by invitation. Apply at /developers/apply, then enter your invite code in the developer console.')
    await rateLimit(ctx.redis, `apps:${owner}`, 10, 86_400)
    const i = await body(c, z.object({ name: z.string().trim().min(2).max(60), origins: z.array(origin).max(10).default([]), webhookUrl: z.string().url().max(500).optional() }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
    const id = `app_${randomToken(9)}`
    const key = `klyro_${ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'live' : 'test'}_${randomToken(24)}`
    const secret = `whsec_${randomToken(24)}`
    await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_url, webhook_secret) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, owner, i.name, i.origins, hashKey(key), key.slice(0, 14), i.webhookUrl ?? null, secret])
    return c.json({ id, apiKey: key, webhookSecret: secret }, 201)
  })

  r.put('/accounts/:address/apps/:id', requireStellar, async (c) => {
    const a = await own(c.req.param('id'), c.get('stellarAddress'))
    const i = await body(c, z.object({ name: z.string().trim().min(2).max(60).optional(), origins: z.array(origin).max(10).optional(), webhookUrl: z.string().url().max(500).nullable().optional(), settlementAddress: stellarAddress.nullable().optional() }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
    if (i.settlementAddress) await checkSettlement(ctx, i.settlementAddress)
    if (i.settlementAddress !== undefined) await ctx.db.query('update dev_apps set settlement_address = $2 where id = $1', [a.id, i.settlementAddress])
    await ctx.db.query('update dev_apps set name = coalesce($2, name), origins = coalesce($3, origins), webhook_url = case when $5 then $4 else webhook_url end where id = $1', [
      a.id,
      i.name ?? null,
      i.origins ?? null,
      i.webhookUrl ?? null,
      i.webhookUrl !== undefined,
    ])
    return c.json({ ok: true })
  })

  r.post('/accounts/:address/apps/:id/rotate', requireStellar, async (c) => {
    const a = await own(c.req.param('id'), c.get('stellarAddress'))
    const key = `klyro_${ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'live' : 'test'}_${randomToken(24)}`
    await ctx.db.query('update dev_apps set key_hash = $2, key_prefix = $3 where id = $1', [a.id, hashKey(key), key.slice(0, 14)])
    return c.json({ apiKey: key })
  })

  r.delete('/accounts/:address/apps/:id', requireStellar, async (c) => {
    const a = await own(c.req.param('id'), c.get('stellarAddress'))
    await ctx.db.query('update dev_apps set revoked_at = now() where id = $1', [a.id])
    return c.json({ ok: true })
  })

  /** Prepaid balance: what's left, where to top up (deposit account + this developer's memo), usage this month. */
  r.get('/accounts/:address/developer/billing', requireStellar, async (c) => {
    const owner = c.get('stellarAddress')
    const { depositAccount } = await import('../stellar/deposits')
    const kp = depositAccount(ctx)
    const { rows } = await ctx.db.query(
      `insert into dev_balances (owner) values ($1) on conflict (owner) do update set owner = excluded.owner returning usd, topup_memo::text as memo`,
      [owner],
    )
    const apps = await ctx.db.query(`select id, name from dev_apps where owner = $1 and revoked_at is null order by created_at`, [owner])
    const usage = await Promise.all(apps.rows.map(async (a) => ({ id: a.id, name: a.name, callsThisMonth: await monthCalls(ctx, a.id) })))
    const topups = await ctx.db.query('select usd, tx_hash, created_at from dev_topups where owner = $1 order by created_at desc limit 20', [owner])
    return c.json({
      balanceUsd: Number(rows[0].usd),
      topUp: kp ? { address: kp.publicKey(), memo: rows[0].memo, muxed: muxed(kp.publicKey(), rows[0].memo), asset: 'USDC' } : null,
      pricing: { ...PRICING, usdPerCall: USD_PER_CALL },
      apps: usage,
      topups: topups.rows.map((t) => ({ usd: Number(t.usd), tx: t.tx_hash, at: t.created_at })),
    })
  })

  r.get('/accounts/:address/apps/:id/usage', requireStellar, async (c) => {
    const a = await own(c.req.param('id'), c.get('stellarAddress'))
    const { rows } = await ctx.db.query(`select day, metric, count, amount from dev_usage where app_id = $1 and day > (now() at time zone 'utc')::date - 31 order by day`, [a.id])
    const month = rows.filter((x) => new Date(x.day).getUTCMonth() === new Date().getUTCMonth())
    const calls = month.filter((x) => x.metric === 'call').reduce((s, x) => s + Number(x.count), 0)
    const volume = month.filter((x) => x.metric === 'payment').reduce((s, x) => s + Number(x.amount), 0)
    const estimate = Math.max(0, calls - PRICING.freeCallsPerMonth) / 1000 * PRICING.usdPer1kCalls + (volume * PRICING.paymentFeeBps) / 10_000
    return c.json({ days: rows.map((x) => ({ day: new Date(x.day).toISOString().slice(0, 10), metric: x.metric, count: Number(x.count), amount: Number(x.amount) })), month: { calls, paymentVolumeUsd: volume, estimateUsd: Math.round(estimate * 100) / 100 }, pricing: PRICING })
  })
  return r
}

/** Public and API-key routes under /v1/connect. */
export function connectRoutes(ctx: Ctx) {
  const r = new Router<AEnv>()

  const apiKey: MiddlewareHandler<AEnv> = async (c, next) => {
    const k = c.req.header('x-klyro-key') ?? ''
    if (!/^klyro_(test|live)_[A-Za-z0-9_-]{20,}$/.test(k)) throw unauthorized('Send your API key in the x-klyro-key header.')
    const { rows } = await ctx.db.query('select id, owner, webhook_url, webhook_secret from dev_apps where key_hash = $1 and revoked_at is null', [hashKey(k)])
    if (!rows[0]) throw unauthorized('Unknown or revoked API key.')
    await rateLimit(ctx.redis, `ck:${rows[0].id}`, 600, 60)
    // Past the free calls, each call needs prepaid balance.
    if ((await monthCalls(ctx, rows[0].id)) >= PRICING.freeCallsPerMonth && (await devBalance(ctx, rows[0].owner)) < USD_PER_CALL)
      throw new ApiError(402, 'balance_required', `This app has used its ${PRICING.freeCallsPerMonth} free calls this month and the developer balance is empty. Top up USDC in the Klyro developer console.`)
    await meter(ctx, rows[0].id, 'call')
    c.set('devApp', rows[0])
    await next()
  }

  /** What the popup shows and checks: the app's name and the origins it may answer. */
  r.get('/apps/:id', async (c) => {
    await rateLimit(ctx.redis, `ca:${c.get('ipHash')}`, 120, 60)
    const { rows } = await ctx.db.query('select id, name, origins from dev_apps where id = $1 and revoked_at is null', [c.req.param('id')])
    if (!rows[0]) throw notFound('No such app.')
    return c.json({ id: rows[0].id, name: rows[0].name, origins: rows[0].origins })
  })

  /** The popup reports a completed connect, for the app's usage. */
  r.post('/apps/:id/events', async (c) => {
    await rateLimit(ctx.redis, `ce:${c.get('ipHash')}`, 60, 60)
    const i = await body(c, z.object({ kind: z.enum(['connect', 'sign', 'session']) }))
    const { rows } = await ctx.db.query('select id from dev_apps where id = $1 and revoked_at is null', [c.req.param('id')])
    if (rows[0]) await meter(ctx, rows[0].id, i.kind)
    return c.json({ ok: true })
  })

  r.post('/payment-requests', apiKey, async (c) => {
    const app = c.get('devApp')
    const n = stellarNet(ctx)
    if (!n) throw new ApiError(503, 'not_configured', 'Stellar is not enabled.')
    const i = await body(c, z.object({ to: stellarAddress, asset: z.enum(['XLM', 'USDC']), amount: amountField.optional(), memo: z.string().max(80).optional(), expiresInSecs: z.number().int().min(300).max(90 * 86_400).default(86_400) }))
    const id = randomToken(9)
    await ctx.db.query(
      `insert into payment_requests (id, network, to_address, asset, amount, memo, webhook_url, webhook_secret, expires_at, app_id) values ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9), $10)`,
      [id, n.name, i.to, i.asset, i.amount ?? null, i.memo ?? null, app.webhook_url, app.webhook_url ? app.webhook_secret : null, i.expiresInSecs, app.id],
    )
    await meter(ctx, app.id, 'payment_request')
    return c.json({ id, url: `${ctx.cfg.APP_URL}/pay/${id}`, status: 'open' }, 201)
  })

  r.get('/payment-requests/:id', apiKey, async (c) => {
    const app = c.get('devApp')
    const { rows } = await ctx.db.query('select * from payment_requests where id = $1 and app_id = $2', [c.req.param('id'), app.id])
    const p = rows[0]
    if (!p) throw notFound('No such payment request for this app.')
    await meter(ctx, app.id, 'read')
    return c.json({ id: p.id, to: p.to_address, asset: p.asset, amount: p.amount, memo: p.memo, status: p.status, paidTx: p.paid_tx, paidBy: p.paid_by, paidAt: p.paid_at })
  })

  /* ---------------------------------------------------------- naira collections (Linq) */
  // An app's users pay naira by bank transfer; Linq converts it; Klyro forwards the USDC (less its
  // fee) to the app's settlement address and sends a signed webhook. Same pipeline as Klyro's own Buy.
  const nairaOn = async () => {
    const { onrampOff } = await import('../stellar/onramp')
    const why = onrampOff(ctx)
    if (why) throw new ApiError(503, 'naira_off', why.replace('Buying with naira', 'Naira collections'))
  }
  const linqRefFor = (appId: string, customerRef: string) => `kla_${createHash('sha256').update(`${appId}:${customerRef}`).digest('hex').slice(0, 24)}`
  const customerRefField = z.string().trim().min(1).max(64).regex(/^[\w.:@-]+$/, 'letters, digits and . _ : @ - only')

  r.get('/naira/rate', apiKey, async (c) => {
    await nairaOn()
    const { onrampRate } = await import('../stellar/onramp')
    return c.json({ rate: await onrampRate(ctx), currency: 'NGN', per: 'USDC', feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_MAX_NGN })
  })

  /** Registers one of the app's users and checks their NIN with Linq (once). The NIN is never stored. */
  r.post('/naira/customers', apiKey, async (c) => {
    const app = c.get('devApp')
    await nairaOn()
    await rateLimit(ctx.redis, `cnk:${app.id}`, 60, 3600)
    const i = await body(
      c,
      z.object({
        customerRef: customerRefField,
        firstName: z.string().trim().min(1).max(60),
        lastName: z.string().trim().min(1).max(60),
        email: z.string().trim().email().max(120),
        phone: z.string().trim().regex(/^(\+?234|0)[789][01]\d{8}$/, 'a Nigerian phone number, e.g. 08012345678'),
        nin: z.string().regex(/^\d{11}$/, '11 digits'),
      }),
    )
    const ref = linqRefFor(app.id, i.customerRef)
    await ctx.db.query(
      `insert into connect_naira_customers (app_id, customer_ref, linq_ref, first_name, last_name, email, phone) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (app_id, customer_ref) do update set first_name = $4, last_name = $5, email = $6, phone = $7, updated_at = now()`,
      [app.id, i.customerRef, ref, i.firstName, i.lastName, i.email, i.phone],
    )
    const { verifyCustomer } = await import('../stellar/onramp')
    await verifyCustomer(ctx, ref, i, i.nin)
    await ctx.db.query('update connect_naira_customers set verified_at = coalesce(verified_at, now()), updated_at = now() where app_id = $1 and customer_ref = $2', [app.id, i.customerRef])
    await meter(ctx, app.id, 'naira_customer')
    return c.json({ customerRef: i.customerRef, verified: true })
  })

  r.get('/naira/customers/:ref', apiKey, async (c) => {
    const app = c.get('devApp')
    const { rows } = await ctx.db.query('select verified_at from connect_naira_customers where app_id = $1 and customer_ref = $2', [app.id, c.req.param('ref')])
    if (!rows[0]) throw notFound('No such customer for this app.')
    return c.json({ customerRef: c.req.param('ref'), verified: !!rows[0].verified_at })
  })

  /** Opens a naira payment for a verified customer: show payTo to them; credit them on naira.order.delivered. */
  r.post('/naira/orders', apiKey, async (c) => {
    const app = c.get('devApp')
    await nairaOn()
    const i = await body(
      c,
      z.object({
        customerRef: customerRefField,
        amountNgn: z.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_MAX_NGN),
        idempotencyKey: z.string().trim().min(8).max(100),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    const { appOrder, openOrder } = await import('../stellar/onramp')
    // The same key returns the same order, never a second one.
    const prior = (await ctx.db.query('select * from onramp_orders where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0]
    if (prior) return c.json({ order: appOrder(prior), replayed: true })
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    await rateLimit(ctx.redis, `cno:${app.id}`, 120, 3600)
    const cust = (await ctx.db.query('select linq_ref, verified_at from connect_naira_customers where app_id = $1 and customer_ref = $2', [app.id, i.customerRef])).rows[0]
    if (!cust?.verified_at) throw new ApiError(400, 'customer_not_verified', 'Register and verify this customer first (POST /v1/connect/naira/customers).')
    const settle = (await ctx.db.query('select coalesce(settlement_address, owner) as s from dev_apps where id = $1', [app.id])).rows[0].s as string
    const row = await openOrder(ctx, { linqRef: cust.linq_ref, amountNgn: i.amountNgn, deliverTo: settle, appId: app.id, appCustomerRef: i.customerRef, metadata: i.metadata, idempotencyKey: i.idempotencyKey })
    await meter(ctx, app.id, 'naira_order', Number(row.amount_usdc))
    return c.json({ order: appOrder(row), replayed: false }, 201)
  })

  r.get('/naira/orders/:id', apiKey, async (c) => {
    const app = c.get('devApp')
    const { rows } = await ctx.db.query('select * from onramp_orders where id = $1 and app_id = $2', [c.req.param('id'), app.id])
    if (!rows[0]) throw notFound('No such order for this app.')
    const { appOrder, onrampOff, refresh } = await import('../stellar/onramp')
    const o = onrampOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    await meter(ctx, app.id, 'read')
    return c.json({ order: appOrder(o) })
  })

  r.get('/naira/orders', apiKey, async (c) => {
    const app = c.get('devApp')
    const q = query(c, z.object({ customerRef: z.string().max(64).optional() }))
    const { rows } = await ctx.db.query('select * from onramp_orders where app_id = $1 and ($2::text is null or app_customer_ref = $2) order by created_at desc limit 50', [app.id, q.customerRef ?? null])
    const { appOrder } = await import('../stellar/onramp')
    return c.json({ items: rows.map(appOrder) })
  })

  /* ---------------------------------------------------------- naira payouts (Linq) */
  // The app pays naira into a bank account: Klyro checks the account and opens the Linq order; the
  // app sends the USDC from its own Stellar wallet to the order's deposit address within 10 minutes.
  // Klyro never holds the app's funds. A failed payout's USDC comes back to the app's settlement address.
  const payoutsOn = async () => {
    const { cashoutOff } = await import('../stellar/cashout')
    const why = cashoutOff(ctx)
    if (why) throw new ApiError(503, 'naira_off', why.replace('Cash-out to a bank', 'Naira payouts'))
  }
  const bankFields = { bankCode: z.string().regex(/^\d{3,6}$/), accountNumber: z.string().regex(/^\d{10}$/, '10 digits') }

  r.get('/naira/banks', apiKey, async (c) => {
    await payoutsOn()
    const { nairaBanks } = await import('../stellar/cashout')
    return c.json({ items: await nairaBanks(ctx) })
  })

  r.post('/naira/verify-bank', apiKey, async (c) => {
    const app = c.get('devApp')
    await payoutsOn()
    await rateLimit(ctx.redis, `cvb:${app.id}`, 120, 3600)
    const i = await body(c, z.object(bankFields))
    const { verifyBank } = await import('../stellar/cashout')
    await meter(ctx, app.id, 'read')
    return c.json({ accountName: await verifyBank(ctx, i.bankCode, i.accountNumber) })
  })

  r.post('/naira/payouts', apiKey, async (c) => {
    const app = c.get('devApp')
    await payoutsOn()
    const i = await body(
      c,
      z.object({
        ...bankFields,
        amountNgn: z.number().min(100).max(ctx.cfg.LINQ_MAX_NGN),
        idempotencyKey: z.string().trim().min(8).max(100),
        customerRef: customerRefField.optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    const { appPayout, openPayout, cashoutFee } = await import('../stellar/cashout')
    const { depositAccount } = await import('../stellar/deposits')
    const kp = depositAccount(ctx)
    if (!kp) throw unavailable('Payouts are not set up on this deployment yet.', 'payouts_unavailable')
    // The app pays Klyro's deposit account (the amount plus Klyro's fee) with this payout's memo,
    // or the same as one M address. Klyro forwards the amount to the payout provider.
    const deposit = (o: Record<string, any>) => ({
      address: kp.publicKey(),
      memo: String(o.deposit_memo),
      muxed: muxed(kp.publicKey(), String(o.deposit_memo)),
      asset: 'USDC',
      amount: fromUnits(toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)),
      payoutUsdc: o.amount_usdc,
      klyroFeeUsdc: o.fee_usdc ?? '0',
      expiresAt: o.deadline,
    })
    const prior = (await ctx.db.query('select * from cashout_orders where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0]
    if (prior) return c.json({ payout: appPayout(prior), deposit: deposit(prior), replayed: true })
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    await rateLimit(ctx.redis, `cpo:${app.id}`, 120, 3600)
    const refundTo = (await ctx.db.query('select coalesce(settlement_address, owner) as s from dev_apps where id = $1', [app.id])).rows[0].s as string
    const opened = await openPayout(ctx, { bankCode: i.bankCode, accountNumber: i.accountNumber, amountNgn: i.amountNgn, owner: refundTo, appId: app.id, appCustomerRef: i.customerRef, metadata: i.metadata, idempotencyKey: i.idempotencyKey })
    const row = (await ctx.db.query(`update cashout_orders set fee_usdc = $2, deposit_memo = nextval('order_deposit_memo_seq') where id = $1 returning *`, [opened.id, cashoutFee(ctx, opened.amount_usdc)])).rows[0]
    await meter(ctx, app.id, 'naira_payout', Number(row.amount_usdc))
    return c.json({ payout: appPayout(row), deposit: deposit(row), replayed: false }, 201)
  })

  r.get('/naira/payouts/:id', apiKey, async (c) => {
    const app = c.get('devApp')
    const { rows } = await ctx.db.query('select * from cashout_orders where id = $1 and app_id = $2', [c.req.param('id'), app.id])
    if (!rows[0]) throw notFound('No such payout for this app.')
    const { appPayout, cashoutOff, refresh } = await import('../stellar/cashout')
    const o = cashoutOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    await meter(ctx, app.id, 'read')
    return c.json({ payout: appPayout(o) })
  })

  r.get('/naira/payouts', apiKey, async (c) => {
    const app = c.get('devApp')
    const q = query(c, z.object({ customerRef: z.string().max(64).optional() }))
    const { rows } = await ctx.db.query('select * from cashout_orders where app_id = $1 and ($2::text is null or app_customer_ref = $2) order by created_at desc limit 50', [app.id, q.customerRef ?? null])
    const { appPayout } = await import('../stellar/cashout')
    return c.json({ items: rows.map(appPayout) })
  })

  /** Checks a message an account signed for this app in the popup. */
  r.post('/verify-message', apiKey, async (c) => {
    const app = c.get('devApp')
    const n = stellarNet(ctx)
    if (!n) throw new ApiError(503, 'not_configured', 'Stellar is not enabled.')
    const i = await body(c, z.object({ address: stellarAddress, message: z.string().min(1).max(2000), publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    await meter(ctx, app.id, 'verify')
    const key = uncompressed(decodeB64(i.publicKey))
    const v = verifyAssertion(
      { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) },
      { publicKey: key, challenge: messageChallenge(app.id, i.message), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 },
    )
    if (!v.ok) return c.json({ valid: false, reason: v.reason })
    const s = await readAccount(n, i.address)
    const onAccount = s.passkeys.includes(Buffer.from(key).toString('base64'))
    return c.json({ valid: onAccount, reason: onAccount ? undefined : 'That passkey is not on this account.' })
  })

  r.get('/message-challenge', (c) => {
    const q = query(c, z.object({ app: z.string().max(40), message: z.string().min(1).max(2000) }))
    return c.json({ challenge: b64url(messageChallenge(q.app, q.message)) })
  })
  return r
}
