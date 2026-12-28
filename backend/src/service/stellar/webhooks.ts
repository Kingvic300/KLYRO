/**
 * Outgoing webhooks (payment confirmations). Each delivery is signed:
 *   X-Klyro-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the webhook secret>
 * Retried with backoff for about three days, then marked dead: the developer is emailed and can send it again from the console.
 */
import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import type { Ctx } from '../../configuration/context'
import { mails } from '../email/messages'

/** Waits 1, 2, 4 … 128 minutes, then every 4 hours: about three days in all. */
const MAX_ATTEMPTS = 26
const waitSecs = (attempts: number) => Math.min(30 * 2 ** attempts, 4 * 3600)
/** The failure after which the developer first hears that their server isn't answering (about 15 minutes in). */
const WARN_AT = 5
/** Webhooks sent in one pass: in all, and to one address. */
const PASS = 200
const PER_URL = 20
/** An address that has taken this long in a pass leaves its other webhooks for the next one. */
const TURN_MS = 10_000

/** A loopback, private, link-local, carrier-grade NAT or reserved address, in any spelling (including IPv4 inside IPv6). */
export function privateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, '')
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(v)
  if (mapped) {
    const four = mapped[1] ?? [parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255, parseInt(mapped[3], 16) >> 8, parseInt(mapped[3], 16) & 255].join('.')
    return privateAddress(four)
  }
  if (isIP(v) === 4) return /^(0\.|10\.|127\.|169\.254\.|192\.168\.|192\.0\.0\.|198\.1[89]\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|2(2[4-9]|[3-5]\d)\.)/.test(v)
  if (isIP(v) === 6) return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v)
  return false
}

/** Where a webhook name points right now: refused when any answer is a private address (checked on each delivery, so a name that is changed later is caught). */
async function resolvesPublic(host: string): Promise<boolean> {
  const h = host.replace(/^\[|\]$/g, '')
  if (isIP(h)) return !privateAddress(h)
  try {
    const all = await lookup(h, { all: true })
    return all.length > 0 && all.every((a) => !privateAddress(a.address))
  } catch {
    return true // does not resolve: the delivery itself fails and is retried
  }
}

export function safeWebhookUrl(ctx: Ctx, raw: string) {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')
  const privateIp = isIP(host) !== 0 && privateAddress(host)
  if (ctx.cfg.NODE_ENV !== 'production' && u.protocol === 'http:' && local) return true
  return u.protocol === 'https:' && !local && !privateIp
}

export const signWebhook = (secret: string, t: number, body: string) => createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')

export async function enqueueWebhook(ctx: Ctx, url: string, secret: string, event: string, data: Record<string, unknown>, appId: string | null = null) {
  await ctx.db.query('insert into webhook_deliveries (url, secret, event, payload, app_id) values ($1,$2,$3,$4,$5)', [url, secret, event, JSON.stringify({ event, data, sentAt: new Date().toISOString() }), appId])
}

type Row = Record<string, any>

/** Sends one webhook. Null when the server took it, else what went wrong. */
async function send(ctx: Ctx, d: Row): Promise<string | null> {
  const body = JSON.stringify(d.payload)
  const t = Math.floor(Date.now() / 1000)
  try {
    if (ctx.cfg.NODE_ENV === 'production' && !(await resolvesPublic(new URL(d.url).hostname))) throw new Error('The address resolves to a private network.')
    const res = await ctx.fetch(d.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Klyro-Webhooks/1', 'x-klyro-event': d.event, 'x-klyro-delivery': String(d.id), 'x-klyro-signature': `t=${t},v1=${signWebhook(d.secret, t, body)}` },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TURN_MS),
    })
    return res.status < 200 || res.status >= 300 ? `HTTP ${res.status}` : null
  } catch (e) {
    return (e as Error).message.slice(0, 200)
  }
}

/** The name of an app and where its developer reads email. Null once it is revoked. */
export async function developerOf(ctx: Ctx, appId: string): Promise<{ name: string; email: string | null } | null> {
  const { rows } = await ctx.db.query(
    `select a.name, coalesce(e.email, r.email) as email from dev_apps a
       left join stellar_emails e on e.address = a.owner and e.verified_at is not null
       left join dev_accounts d on d.address = a.owner left join dev_access_requests r on r.id = d.request_id where a.id = $1 and a.revoked_at is null`,
    [appId],
  )
  return rows[0] ?? null
}

/** Emails the developer that their server is not taking webhooks, at most once a day for each app. Never throws. */
async function warn(ctx: Ctx, d: Row, error: string, lost: boolean) {
  if (!d.app_id || !ctx.email) return
  const key = `wh:told:${d.app_id}${lost ? ':lost' : ''}`
  try {
    const app = await developerOf(ctx, d.app_id)
    if (!app?.email || !(await ctx.redis.set(key, '1', 'EX', 86_400, 'NX'))) return
    await ctx.email.send({ to: app.email, ...mails.webhooksFailing(ctx.cfg.APP_URL, { appId: d.app_id, app: app.name, url: d.url, error, lost }) }).catch(async (e) => {
      await ctx.redis.del(key)
      throw e
    })
  } catch (e) {
    ctx.log.warn({ app: d.app_id, err: (e as Error).message }, 'webhook failure email not sent')
  }
}

/** One address's webhooks, oldest first. Stops at the first failure or when its turn is over, so a slow server only delays itself. */
async function sendTo(ctx: Ctx, rows: Row[]) {
  const until = Date.now() + TURN_MS
  for (const [i, d] of rows.entries()) {
    const error = Date.now() < until ? await send(ctx, d) : undefined
    if (error === undefined) return ctx.db.query(`update webhook_deliveries set next_at = now() where id = any($1) and status = 'pending'`, [rows.slice(i).map((x) => x.id)])
    const attempts = d.attempts + 1
    if (error === null) {
      await ctx.db.query(`update webhook_deliveries set status = 'delivered', attempts = $2, last_error = null where id = $1`, [d.id, attempts])
      continue
    }
    const dead = attempts >= MAX_ATTEMPTS
    await ctx.db.query(`update webhook_deliveries set status = $2, attempts = $3, last_error = $4, next_at = now() + make_interval(secs => $5) where id = $1`, [d.id, dead ? 'dead' : 'pending', attempts, error, waitSecs(attempts)])
    if (dead || attempts === WARN_AT) await warn(ctx, d, error, dead)
    const rest = rows.slice(i + 1).map((x) => x.id)
    if (rest.length) await ctx.db.query(`update webhook_deliveries set next_at = now() where id = any($1) and status = 'pending'`, [rest])
    return
  }
}

/** Sends what is due (worker). Each address gets its own turn, side by side, so one server that hangs holds up nobody else's. */
export async function webhookTick(ctx: Ctx) {
  const { rows } = await ctx.db.query(
    `update webhook_deliveries set next_at = now() + interval '1 minute' where id in (
       select id from webhook_deliveries where status = 'pending' and next_at <= now() and id in (
         select id from (select id, next_at, row_number() over (partition by url order by next_at, id) as turn from webhook_deliveries where status = 'pending' and next_at <= now()) due
          where turn <= $1 order by turn, next_at limit $2) for update skip locked) returning *`,
    [PER_URL, PASS],
  )
  const byUrl = new Map<string, Row[]>()
  for (const d of rows.sort((a, b) => Number(a.id) - Number(b.id))) byUrl.set(d.url, [...(byUrl.get(d.url) ?? []), d])
  await Promise.all([...byUrl.values()].map((list) => sendTo(ctx, list).catch((e) => ctx.log.warn({ url: list[0].url, err: (e as Error).message }, 'webhook pass failed; will retry'))))
  return rows.length
}
