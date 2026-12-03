/**
 * Klyro usernames. Each Stellar wallet may hold one public name (3 to 20 letters, digits or _),
 * so it can be paid as @name. Looking a name up is public, like an address; only the wallet
 * itself can claim, change or drop its name. The payer always sees the address in the review.
 */
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound } from '../lib/errors'
import { body, query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { stellarAddress } from './actions'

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

export function usernameRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Hono<{ Variables: { stellarAddress: string; ipHash: string } }>()

  /** The wallet behind @name. */
  r.get('/usernames/:name', async (c) => {
    await rateLimit(ctx.redis, `un:get:${c.get('ipHash')}`, 120, 60)
    const n = normalizeUsername(c.req.param('name'))
    if (!n.ok) throw notFound('No Klyro user has that username.')
    const { rows } = await ctx.db.query('select name, address from stellar_usernames where name = $1', [n.name])
    if (!rows[0]) throw notFound('No Klyro user has that username.')
    return c.json({ name: rows[0].name as string, address: rows[0].address as string })
  })

  /** The username of a wallet, if it has one (so a payment can show @name instead of an address). */
  r.get('/usernames', async (c) => {
    await rateLimit(ctx.redis, `un:rev:${c.get('ipHash')}`, 120, 60)
    const q = query(c, z.object({ address: stellarAddress }))
    const { rows } = await ctx.db.query('select name from stellar_usernames where address = $1', [q.address])
    return c.json({ name: (rows[0]?.name as string | undefined) ?? null })
  })

  /** Claims or changes this wallet's username. */
  r.put('/accounts/:address/username', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    await rateLimit(ctx.redis, `un:set:${address}`, 10, 3600)
    const i = await body(c, z.object({ name: z.string().max(40) }))
    const n = normalizeUsername(i.name)
    if (!n.ok) throw bad(n.reason, 'invalid_username')
    try {
      await ctx.db.query(
        `insert into stellar_usernames (name, address) values ($1, $2)
         on conflict (address) do update set name = excluded.name, updated_at = now()`,
        [n.name, address],
      )
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ApiError(409, 'username_taken', 'Someone already has that username.')
      throw e
    }
    return c.json({ name: n.name, address })
  })

  r.delete('/accounts/:address/username', requireStellar, async (c) => {
    await ctx.db.query('delete from stellar_usernames where address = $1', [c.get('stellarAddress')])
    return c.json({ ok: true })
  })

  return r
}
