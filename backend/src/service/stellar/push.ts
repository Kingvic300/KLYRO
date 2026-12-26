/**
 * Web Push: when a computer asks this wallet's phone to approve something, and when a slow swap lands or comes back,
 * every browser the wallet turned notifications on in gets one, even with Klyro closed. Tapping it
 * opens the request (/app?approve=…) or the history. Off when the VAPID keys are not configured.
 */
import webpush from 'web-push'
import type { Ctx } from '../../configuration/context'
import { bad } from '../../exception/errors'

/** The push services browsers use. Anything else is refused, so the server never posts to an arbitrary URL. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/]
/** Browsers kept per wallet: the newest. */
const MAX_PER_WALLET = 10

export const pushEnabled = (ctx: Ctx) => !!(ctx.cfg.WEB_PUSH_PUBLIC_KEY && ctx.cfg.WEB_PUSH_PRIVATE_KEY)

function subject(ctx: Ctx) {
  if (ctx.cfg.WEB_PUSH_SUBJECT) return ctx.cfg.WEB_PUSH_SUBJECT
  const site = [...(ctx.cfg.WEBAUTHN_ORIGINS ?? []), ...ctx.cfg.CORS_ALLOWED_ORIGINS].find((o) => o.startsWith('https://'))
  return site ?? 'mailto:push@klyro.invalid'
}

export function checkEndpoint(endpoint: string) {
  let u: URL
  try {
    u = new URL(endpoint)
  } catch {
    throw bad('That is not a push address.', 'push_endpoint')
  }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.some((h) => h.test(u.hostname))) throw bad('That push service is not supported.', 'push_endpoint')
}

export async function savePushSubscription(ctx: Ctx, address: string, s: { endpoint: string; p256dh: string; auth: string; device: string }) {
  checkEndpoint(s.endpoint)
  await ctx.db.query(
    `insert into stellar_push_subscriptions (endpoint, address, p256dh, auth, device) values ($1, $2, $3, $4, $5)
     on conflict (endpoint) do update set address = excluded.address, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device, created_at = now()`,
    [s.endpoint, address, s.p256dh, s.auth, s.device],
  )
  await ctx.db.query(
    `delete from stellar_push_subscriptions where address = $1 and endpoint not in (select endpoint from stellar_push_subscriptions where address = $1 order by created_at desc limit $2)`,
    [address, MAX_PER_WALLET],
  )
}

export async function removePushSubscription(ctx: Ctx, address: string, endpoint: string) {
  await ctx.db.query('delete from stellar_push_subscriptions where address = $1 and endpoint = $2', [address, endpoint])
}

/** Notifies every browser of `address`, best effort: a failure never fails the request that caused it. */
export async function pushTo(ctx: Ctx, address: string, msg: { title: string; body: string; url: string; tag: string; ttl: number }) {
  if (!pushEnabled(ctx)) return
  const { rows } = await ctx.db.query<{ endpoint: string; p256dh: string; auth: string }>('select endpoint, p256dh, auth from stellar_push_subscriptions where address = $1', [address]).catch(() => ({ rows: [] }))
  const payload = JSON.stringify({ title: msg.title, body: msg.body, url: msg.url, tag: msg.tag })
  await Promise.all(
    rows.map(async (r) => {
      try {
        await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, payload, {
          vapidDetails: { subject: subject(ctx), publicKey: ctx.cfg.WEB_PUSH_PUBLIC_KEY!, privateKey: ctx.cfg.WEB_PUSH_PRIVATE_KEY! },
          TTL: Math.max(30, msg.ttl),
          urgency: 'high',
          timeout: 5000,
        })
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        // Gone: the browser unsubscribed or the app was removed.
        if (status === 404 || status === 410) await removePushSubscription(ctx, address, r.endpoint).catch(() => {})
        else ctx.log.warn({ status, err: (e as Error).message }, 'push failed')
      }
    }),
  )
}

/** A swap between networks landed, or came back. Never throws. `id` is the order's, so one order shows once. */
export async function tellLanded(ctx: Ctx, address: string, m: { id: string; title: string; body: string }) {
  await pushTo(ctx, address, { title: m.title, body: m.body, url: '/app/history', tag: `landed-${m.id}`, ttl: 86_400 }).catch((e) => ctx.log.warn({ order: m.id, err: (e as Error).message }, 'landed notification failed'))
}
