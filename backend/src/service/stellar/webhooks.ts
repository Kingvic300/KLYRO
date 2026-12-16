/**
 * Outgoing webhooks (payment confirmations). Each delivery is signed:
 *   X-Klyro-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the webhook secret>
 * Retried with backoff up to 8 times, then marked dead.
 */
import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import type { Ctx } from '../../configuration/context'

const MAX_ATTEMPTS = 8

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

export async function enqueueWebhook(ctx: Ctx, url: string, secret: string, event: string, data: Record<string, unknown>) {
  await ctx.db.query('insert into webhook_deliveries (url, secret, event, payload) values ($1,$2,$3,$4)', [url, secret, event, JSON.stringify({ event, data, sentAt: new Date().toISOString() })])
}

export async function webhookTick(ctx: Ctx) {
  const { rows } = await ctx.db.query(
    `update webhook_deliveries set next_at = now() + interval '1 minute' where id in (select id from webhook_deliveries where status = 'pending' and next_at <= now() order by next_at limit 20 for update skip locked) returning *`,
  )
  for (const d of rows) {
    const body = JSON.stringify(d.payload)
    const t = Math.floor(Date.now() / 1000)
    let error: string | null = null
    try {
      if (ctx.cfg.NODE_ENV === 'production' && !(await resolvesPublic(new URL(d.url).hostname))) throw new Error('The address resolves to a private network.')
      const res = await ctx.fetch(d.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Klyro-Webhooks/1', 'x-klyro-event': d.event, 'x-klyro-delivery': String(d.id), 'x-klyro-signature': `t=${t},v1=${signWebhook(d.secret, t, body)}` },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      })
      if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`
    } catch (e) {
      error = (e as Error).message.slice(0, 200)
    }
    const attempts = d.attempts + 1
    if (!error) await ctx.db.query(`update webhook_deliveries set status = 'delivered', attempts = $2, last_error = null where id = $1`, [d.id, attempts])
    else
      await ctx.db.query(`update webhook_deliveries set status = $2, attempts = $3, last_error = $4, next_at = now() + make_interval(secs => $5) where id = $1`, [
        d.id,
        attempts >= MAX_ATTEMPTS ? 'dead' : 'pending',
        attempts,
        error,
        Math.min(30 * 2 ** attempts, 6 * 3600),
      ])
  }
  return rows.length
}
