/**
 * Klyro usernames. Each Stellar wallet may hold one public name (3 to 20 letters, digits or _),
 * so it can be paid as @name. A name is bought for a year at USERNAME_PRICE_USDC, paid to Klyro
 * through a payment request, and granted when that payment confirms. Renewing adds a year. A name
 * that runs out stays with its wallet for a 30-day grace period (still payable, renewable only by
 * that wallet), then anyone may buy it. Looking a name up is public, like an address.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound, unavailable } from '../lib/errors'
import { body, query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { randomToken } from '../lib/encoding'
import { stellarAddress, toUnits } from './actions'
import { paymasterTransfer } from './core'
import { stellarNet } from './net'

export const GRACE_DAYS = 30
/** How long a name is held for a buyer while they pay. */
const HOLD_MINUTES = 30

/** Names that would let someone pose as Klyro or a role. */
const RESERVED = new Set([
  'klyro', 'admin', 'administrator', 'support', 'help', 'helpdesk', 'staff', 'team', 'official', 'security', 'billing',
  'payments', 'pay', 'wallet', 'root', 'system', 'mod', 'moderator', 'stellar', 'usdc', 'xlm', 'naira', 'bank', 'cbn', 'linq',
  'refund', 'refunds', 'verify', 'verified', 'kyc', 'null', 'undefined', 'me', 'you', 'everyone',
])

/** Lowercases and strips a leading @. Returns the name, or a reason it cannot be used. */
export function normalizeUsername(input: string): { ok: true; name: string } | { ok: false; reason: string } {
  const name = input.trim().replace(/^@/, '').toLowerCase()
  if (name.length < 3 || name.length > 20) return { ok: false, reason: 'Usernames are 3 to 20 characters.' }
  if (!/^[a-z0-9_]+$/.test(name)) return { ok: false, reason: 'Use only letters, digits and _.' }
  if (/^_|_$|__/.test(name)) return { ok: false, reason: 'An underscore cannot start or end a username, or appear twice in a row.' }
  if (RESERVED.has(name) || name.startsWith('klyro')) return { ok: false, reason: 'That username is reserved.' }
  return { ok: true, name }
}

/** SQL for "still belongs to its wallet": not past expiry plus the grace period. */
const LIVE = `expires_at + interval '${GRACE_DAYS} days' > now()`

type Availability = { available: true; renew: boolean } | { available: false; reason: string }

/** Whether `address` may buy (or renew) `name` now. */
async function availability(ctx: Ctx, name: string, address: string): Promise<Availability> {
  const owned = (await ctx.db.query(`select address from stellar_usernames where name = $1 and ${LIVE}`, [name])).rows[0]
  if (owned && owned.address !== address) return { available: false, reason: 'Someone already has that username.' }
  if (owned) return { available: true, renew: true }
  // Held for someone else who is paying for it right now.
  const held = await ctx.db.query(
    `select 1 from username_orders o join payment_requests p on p.id = o.request_id
     where o.name = $1 and o.address <> $2 and o.status = 'awaiting_payment' and p.status = 'open' and p.expires_at > now()`,
    [name, address],
  )
  if (held.rowCount) return { available: false, reason: 'Someone is buying that username right now. Try again in half an hour.' }
  return { available: true, renew: false }
}

/** Called when a payment request is paid: grants or renews the name, or refunds if it was lost. */
export async function fulfilUsername(ctx: Ctx, requestId: string, payer: string) {
  const { rows } = await ctx.db.query(`update username_orders set status = 'granted', paid_by = $2, updated_at = now() where request_id = $1 and status = 'awaiting_payment' returning *`, [requestId, payer])
  const o = rows[0]
  if (!o) return null
  const db = await ctx.db.connect()
  try {
    await db.query('begin')
    // Lock the name (and the wallet's current name) for this change.
    const cur = (await db.query(`select * from stellar_usernames where name = $1 for update`, [o.name])).rows[0]
    if (cur && cur.address !== o.address && new Date(cur.expires_at).getTime() + GRACE_DAYS * 86_400_000 > Date.now()) throw new Error('Someone else got that username first.')
    if (cur && cur.address === o.address) {
      // Renewal: a year from the later of now and the current end.
      await db.query(`update stellar_usernames set expires_at = greatest(expires_at, now()) + interval '1 year', updated_at = now() where name = $1`, [o.name])
    } else {
      if (cur) await db.query('delete from stellar_usernames where name = $1', [o.name]) // lapsed past its grace period
      await db.query('delete from stellar_usernames where address = $1', [o.address]) // one name per wallet
      await db.query(`insert into stellar_usernames (name, address, expires_at) values ($1, $2, now() + interval '1 year')`, [o.name, o.address])
    }
    await db.query('commit')
    const e = (await ctx.db.query('select expires_at from stellar_usernames where name = $1', [o.name])).rows[0]
    return { status: 'granted' as const, name: o.name as string, kind: o.kind as 'buy' | 'renew', expiresAt: e?.expires_at as Date }
  } catch (err) {
    await db.query('rollback').catch(() => {})
    return refundUsername(ctx, o, (err as Error).message)
  } finally {
    db.release()
  }
}

async function refundUsername(ctx: Ctx, o: Record<string, any>, error: string) {
  await ctx.db.query(`update username_orders set status = 'failed', error = $2, updated_at = now() where id = $1`, [o.id, error])
  const n = stellarNet(ctx)!
  try {
    const r = await paymasterTransfer(n, n.usdcSac, o.paid_by ?? o.address, toUnits(o.price_usdc))
    await ctx.db.query(`update username_orders set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1`, [o.id, r.hash])
    await ctx.db.query(`update payment_requests set status = 'refunded' where id = $1`, [o.request_id])
    return { status: 'refunded' as const, name: o.name as string, error }
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'username refund failed; needs manual refund')
    return { status: 'failed' as const, name: o.name as string, error }
  }
}

export function usernameRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Router<{ Variables: { stellarAddress: string; ipHash: string } }>()
  const price = () => ctx.cfg.USERNAME_PRICE_USDC

  /** The wallet behind @name. */
  r.get('/usernames/:name', async (c) => {
    await rateLimit(ctx.redis, `un:get:${c.get('ipHash')}`, 120, 60)
    const n = normalizeUsername(c.req.param('name'))
    if (!n.ok) throw notFound('No Klyro user has that username.')
    const { rows } = await ctx.db.query(`select name, address from stellar_usernames where name = $1 and ${LIVE}`, [n.name])
    if (!rows[0]) throw notFound('No Klyro user has that username.')
    return c.json({ name: rows[0].name as string, address: rows[0].address as string })
  })

  /** The username of a wallet, if it has one, and when it runs out. */
  r.get('/usernames', async (c) => {
    await rateLimit(ctx.redis, `un:rev:${c.get('ipHash')}`, 120, 60)
    const q = query(c, z.object({ address: stellarAddress }))
    const { rows } = await ctx.db.query(`select name, expires_at from stellar_usernames where address = $1 and ${LIVE}`, [q.address])
    return c.json({ name: (rows[0]?.name as string | undefined) ?? null, expiresAt: rows[0]?.expires_at ?? null, graceDays: GRACE_DAYS, priceUsdc: price() })
  })

  /** Whether this wallet can buy a name, and the price. */
  r.get('/accounts/:address/username/quote', requireStellar, async (c) => {
    await rateLimit(ctx.redis, `un:q:${c.get('stellarAddress')}`, 120, 60)
    const q = query(c, z.object({ name: z.string().max(40) }))
    const n = normalizeUsername(q.name)
    if (!n.ok) return c.json({ name: q.name, available: false, reason: n.reason, priceUsdc: price() })
    const a = await availability(ctx, n.name, c.get('stellarAddress'))
    return c.json({ name: n.name, ...a, priceUsdc: price(), years: 1 })
  })

  /**
   * Opens an order for a name (a new one, or renewing this wallet's own): the wallet pays Klyro
   * the year's price through a payment request, and the name is granted when that confirms.
   */
  r.post('/accounts/:address/username/order', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const net = stellarNet(ctx)
    if (!net) throw unavailable('Usernames need the Stellar network.', 'stellar_off')
    await rateLimit(ctx.redis, `un:o:${address}`, 20, 3600)
    const i = await body(c, z.object({ name: z.string().max(40) }))
    const n = normalizeUsername(i.name)
    if (!n.ok) throw bad(n.reason, 'invalid_username')
    const a = await availability(ctx, n.name, address)
    if (!a.available) throw new ApiError(409, 'username_taken', a.reason)
    const id = `un_${randomToken(8)}`
    const requestId = randomToken(9)
    const amount = price()
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5, now() + make_interval(mins => $6))`, [
      requestId,
      net.name,
      net.paymaster.publicKey(),
      amount,
      `Klyro username @${n.name}, 1 year`,
      HOLD_MINUTES,
    ])
    await ctx.db.query(`insert into username_orders (id, address, name, kind, price_usdc, request_id) values ($1,$2,$3,$4,$5,$6)`, [id, address, n.name, a.renew ? 'renew' : 'buy', amount, requestId])
    return c.json({ orderId: id, name: n.name, kind: a.renew ? 'renew' : 'buy', priceUsdc: amount, requestId, action: { type: 'transfer', asset: 'USDC', to: net.paymaster.publicKey(), amount } }, 201)
  })

  /** Gives the name up now (no refund for the rest of the year). */
  r.delete('/accounts/:address/username', requireStellar, async (c) => {
    await ctx.db.query('delete from stellar_usernames where address = $1', [c.get('stellarAddress')])
    return c.json({ ok: true })
  })

  return r
}
