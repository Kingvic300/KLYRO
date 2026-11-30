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
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { ApiError, bad, notFound, unauthorized } from '../lib/errors'
import { body, query, b64Field } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { b64url, decodeB64, randomToken, sha256 } from '../lib/encoding'
import { verifyAssertion } from '../auth/webauthn'
import { stellarAddress, amount as amountField } from '../stellar/actions'
import { safeWebhookUrl } from '../stellar/webhooks'
import { stellarNet } from '../stellar/net'
import { readAccount } from '../stellar/state'
import { uncompressed } from '../stellar/core'

/** Pricing shown in the dashboard. Metering is real; charging needs a payment processor. */
export const PRICING = { freeCallsPerMonth: 1_000, usdPer1kCalls: 2, paymentFeeBps: 50 }

const hashKey = (k: string) => createHash('sha256').update(k).digest('hex')
const origin = z.string().regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, 'an origin like https://game.example')

export async function meter(ctx: Ctx, appId: string, metric: string, amount = 0) {
  await ctx.db.query(
    `insert into dev_usage (app_id, day, metric, count, amount) values ($1, (now() at time zone 'utc')::date, $2, 1, $3)
     on conflict (app_id, day, metric) do update set count = dev_usage.count + 1, amount = dev_usage.amount + excluded.amount`,
    [appId, metric, amount],
  )
}

/** The message a Klyro account signs for an app: bound to the app, so it can't be replayed elsewhere. */
export const messageChallenge = (appId: string, message: string) => sha256(`KLYRO_MESSAGE_V1\napp:${appId}\n${message}`)

type AEnv = Env & { Variables: Env['Variables'] & { stellarAddress: string; devApp: { id: string; owner: string; webhook_url: string | null; webhook_secret: string } } }

/** Dashboard routes, mounted inside /v1/stellar behind the passkey sign-in. */
export function devAppRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Hono<AEnv>()
  const own = async (id: string, owner: string) => {
    const { rows } = await ctx.db.query('select * from dev_apps where id = $1 and owner = $2 and revoked_at is null', [id, owner])
    if (!rows[0]) throw notFound('No such app.')
    return rows[0]
  }
  const view = (a: Record<string, any>) => ({ id: a.id, name: a.name, origins: a.origins, keyPrefix: a.key_prefix, webhookUrl: a.webhook_url, createdAt: a.created_at })

  r.get('/accounts/:address/apps', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from dev_apps where owner = $1 and revoked_at is null order by created_at', [c.get('stellarAddress')])
    return c.json({ items: rows.map(view), pricing: PRICING })
  })

  r.post('/accounts/:address/apps', requireStellar, async (c) => {
    const owner = c.get('stellarAddress')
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
    const i = await body(c, z.object({ name: z.string().trim().min(2).max(60).optional(), origins: z.array(origin).max(10).optional(), webhookUrl: z.string().url().max(500).nullable().optional() }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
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

  r.get('/accounts/:address/apps/:id/usage', requireStellar, async (c) => {
    const a = await own(c.req.param('id'), c.get('stellarAddress'))
    const { rows } = await ctx.db.query(`select day, metric, count, amount from dev_usage where app_id = $1 and day > (now() at time zone 'utc')::date - 31 order by day`, [a.id])
    const month = rows.filter((x) => new Date(x.day).getUTCMonth() === new Date().getUTCMonth())
    const calls = month.filter((x) => x.metric !== 'payment').reduce((s, x) => s + Number(x.count), 0)
    const volume = month.filter((x) => x.metric === 'payment').reduce((s, x) => s + Number(x.amount), 0)
    const estimate = Math.max(0, calls - PRICING.freeCallsPerMonth) / 1000 * PRICING.usdPer1kCalls + (volume * PRICING.paymentFeeBps) / 10_000
    return c.json({ days: rows.map((x) => ({ day: new Date(x.day).toISOString().slice(0, 10), metric: x.metric, count: Number(x.count), amount: Number(x.amount) })), month: { calls, paymentVolumeUsd: volume, estimateUsd: Math.round(estimate * 100) / 100 }, pricing: PRICING })
  })
  return r
}

/** Public and API-key routes under /v1/connect. */
export function connectRoutes(ctx: Ctx) {
  const r = new Hono<AEnv>()

  const apiKey: MiddlewareHandler<AEnv> = async (c, next) => {
    const k = c.req.header('x-klyro-key') ?? ''
    if (!/^klyro_(test|live)_[A-Za-z0-9_-]{20,}$/.test(k)) throw unauthorized('Send your API key in the x-klyro-key header.')
    const { rows } = await ctx.db.query('select id, owner, webhook_url, webhook_secret from dev_apps where key_hash = $1 and revoked_at is null', [hashKey(k)])
    if (!rows[0]) throw unauthorized('Unknown or revoked API key.')
    await rateLimit(ctx.redis, `ck:${rows[0].id}`, 600, 60)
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
