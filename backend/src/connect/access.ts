/**
 * Developer access by invitation (like Linq's): a developer applies, Klyro staff review the request
 * (Bearer ADMIN_TOKEN), and an approved applicant receives a one-time invite code by email. Entering
 * the code in the developer console unlocks it for that Klyro wallet: only then can it create apps.
 * Codes are stored hashed, expire after 30 days and work once.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { createHash, randomInt } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../context'
import { bad, notFound, unauthorized } from '../lib/errors'
import { body, query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { randomToken } from '../lib/encoding'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O or 1/I
const newCode = () => `KLY-${Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}-${Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`
const hashCode = (c: string) => createHash('sha256').update(c.trim().toUpperCase()).digest('hex')

/** Whether this Klyro wallet may use the developer console. */
export async function isDeveloper(ctx: Ctx, address: string) {
  return !!(await ctx.db.query('select 1 from dev_accounts where address = $1', [address])).rowCount
}

const view = (r: Record<string, any>) => ({
  id: r.id,
  name: r.name,
  company: r.company,
  email: r.email,
  website: r.website,
  useCase: r.use_case,
  volume: r.volume,
  status: r.status,
  note: r.note,
  createdAt: r.created_at,
  reviewedAt: r.reviewed_at,
  redeemedAt: r.redeemed_at,
})

async function mail(ctx: Ctx, to: string, subject: string, text: string) {
  if (!ctx.email) return false
  return ctx.email.send({ to, subject, text }).then(
    () => true,
    (e: Error) => (ctx.log.warn({ err: e.message }, 'developer access email failed'), false),
  )
}

/** Public application and staff review, mounted at /v1/connect. */
export function accessRoutes(ctx: Ctx) {
  const r = new Router<{ Variables: { ipHash: string } }>()
  // The admin token, or a staff wallet signed in with its passkey.
  const admin: MiddlewareHandler = async (c, next) => {
    const { staffOf } = await import('../admin/admin')
    if (!(await staffOf(ctx, c.req.header('authorization')))) throw unauthorized('Staff only.')
    await next()
  }

  r.post('/access-requests', async (c) => {
    await rateLimit(ctx.redis, `dar:${c.get('ipHash')}`, 5, 3600)
    const i = await body(
      c,
      z.object({
        name: z.string().trim().min(2).max(80),
        company: z.string().trim().min(2).max(80),
        email: z.string().trim().email().max(120),
        website: z.string().trim().url().max(200).optional(),
        useCase: z.string().trim().min(20, 'Tell us a little more (20 characters or more).').max(2000),
        volume: z.string().trim().max(120).optional(),
      }),
    )
    const id = `dar_${randomToken(9)}`
    await ctx.db.query('insert into dev_access_requests (id, name, company, email, website, use_case, volume) values ($1,$2,$3,$4,$5,$6,$7)', [id, i.name, i.company, i.email.toLowerCase(), i.website ?? null, i.useCase, i.volume ?? null])
    await mail(ctx, i.email, 'We received your Klyro developer request', `Hi ${i.name},\n\nThanks for applying for Klyro developer access for ${i.company}. We review every request and will email you an invite code once you're approved.\n\nKlyro`)
    if (ctx.cfg.ADMIN_EMAIL) await mail(ctx, ctx.cfg.ADMIN_EMAIL, `Developer request: ${i.company}`, `${i.name} <${i.email}> from ${i.company}${i.website ? ` (${i.website})` : ''}\n\nUse case:\n${i.useCase}\n\nVolume: ${i.volume ?? 'not given'}\n\nRequest ${id}`)
    return c.json({ id, status: 'pending' }, 201)
  })

  r.get('/admin/access-requests', admin, async (c) => {
    const q = query(c, z.object({ status: z.enum(['pending', 'approved', 'rejected', 'redeemed']).optional() }))
    const { rows } = await ctx.db.query('select * from dev_access_requests where ($1::text is null or status = $1) order by created_at desc limit 200', [q.status ?? null])
    return c.json({ items: rows.map(view) })
  })

  /** Approves a request: a new one-time code, emailed to the applicant (and returned to staff). */
  r.post('/admin/access-requests/:id/approve', admin, async (c) => {
    const i = await body(c, z.object({ note: z.string().max(300).optional() }))
    const code = newCode()
    const { rows } = await ctx.db.query(
      `update dev_access_requests set status = 'approved', note = $2, code_hash = $3, code_expires = now() + interval '30 days', reviewed_at = now()
       where id = $1 and status in ('pending', 'approved', 'rejected') returning *`,
      [c.req.param('id'), i.note ?? null, hashCode(code)],
    )
    const r0 = rows[0]
    if (!r0) throw notFound('No such request, or it was already used.')
    const emailed = await mail(
      ctx,
      r0.email,
      'Your Klyro developer access is approved',
      `Hi ${r0.name},\n\nYour Klyro developer access for ${r0.company} is approved.\n\nYour invite code: ${code}\n\nOpen ${ctx.cfg.APP_URL}/console, sign in with your Klyro wallet and enter the code. It works once and expires in 30 days.${i.note ? `\n\n${i.note}` : ''}\n\nKlyro`,
    )
    return c.json({ request: view(r0), code, emailed })
  })

  r.post('/admin/access-requests/:id/reject', admin, async (c) => {
    const i = await body(c, z.object({ note: z.string().max(300).optional() }))
    const { rows } = await ctx.db.query(`update dev_access_requests set status = 'rejected', note = $2, code_hash = null, reviewed_at = now() where id = $1 and status in ('pending', 'approved') returning *`, [c.req.param('id'), i.note ?? null])
    if (!rows[0]) throw notFound('No such request, or it was already used.')
    await mail(ctx, rows[0].email, 'Your Klyro developer request', `Hi ${rows[0].name},\n\nThanks for your interest in Klyro. We can't offer developer access for ${rows[0].company} right now.${i.note ? `\n\n${i.note}` : ''}\n\nKlyro`)
    return c.json({ request: view(rows[0]) })
  })
  return r
}

/** Redeeming an invite code for a Klyro wallet, mounted inside /v1/stellar behind the passkey sign-in. */
export function developerRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Router<{ Variables: { stellarAddress: string } }>()
  r.get('/accounts/:address/developer', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select company, approved_at from dev_accounts where address = $1', [c.get('stellarAddress')])
    return c.json({ approved: !!rows[0], company: rows[0]?.company ?? null, since: rows[0]?.approved_at ?? null })
  })
  r.post('/accounts/:address/developer', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    await rateLimit(ctx.redis, `dcode:${address}`, 10, 3600) // codes can't be guessed by brute force
    const i = await body(c, z.object({ code: z.string().trim().min(6).max(20) }))
    if (await isDeveloper(ctx, address)) return c.json({ approved: true })
    const { rows } = await ctx.db.query(
      `update dev_access_requests set status = 'redeemed', redeemed_by = $2, redeemed_at = now(), code_hash = null
       where code_hash = $1 and status = 'approved' and code_expires > now() returning id, company`,
      [hashCode(i.code), address],
    )
    if (!rows[0]) throw bad('That invite code is not valid, was already used or has expired.', 'bad_code')
    await ctx.db.query('insert into dev_accounts (address, request_id, company) values ($1,$2,$3) on conflict (address) do nothing', [address, rows[0].id, rows[0].company])
    return c.json({ approved: true, company: rows[0].company })
  })
  return r
}

