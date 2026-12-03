import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { hashCode, mail, newCode, view } from './connect/access'

@Injectable()
export class AccessService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async postAccessRequests(ipHash: string, body: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `dar:${ipHash}`, 5, 3600)
    const i = body(z.object({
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
    return { id, status: 'pending' }
  }

  async getAdminAccessRequests(query: Reader) {
    const ctx = this.ctx
    const q = query(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'redeemed']).optional() }))
    const { rows } = await ctx.db.query('select * from dev_access_requests where ($1::text is null or status = $1) order by created_at desc limit 200', [q.status ?? null])
    return { items: rows.map(view) }
  }

  /** Approves a request: a new one-time code, emailed to the applicant (and returned to staff). */
  async postAdminAccessRequestsByIdApprove(id: string, body: Reader) {
    const ctx = this.ctx
    const i = body(z.object({ note: z.string().max(300).optional() }))
    const code = newCode()
    const { rows } = await ctx.db.query(
      `update dev_access_requests set status = 'approved', note = $2, code_hash = $3, code_expires = now() + interval '30 days', reviewed_at = now()
       where id = $1 and status in ('pending', 'approved', 'rejected') returning *`,
      [id, i.note ?? null, hashCode(code)],
    )
    const r0 = rows[0]
    if (!r0) throw notFound('No such request, or it was already used.')
    const emailed = await mail(
      ctx,
      r0.email,
      'Your Klyro developer access is approved',
      `Hi ${r0.name},\n\nYour Klyro developer access for ${r0.company} is approved.\n\nYour invite code: ${code}\n\nOpen ${ctx.cfg.APP_URL}/console, sign in with your Klyro wallet and enter the code. It works once and expires in 30 days.${i.note ? `\n\n${i.note}` : ''}\n\nKlyro`,
    )
    return { request: view(r0), code, emailed }
  }

  async postAdminAccessRequestsByIdReject(id: string, body: Reader) {
    const ctx = this.ctx
    const i = body(z.object({ note: z.string().max(300).optional() }))
    const { rows } = await ctx.db.query(`update dev_access_requests set status = 'rejected', note = $2, code_hash = null, reviewed_at = now() where id = $1 and status in ('pending', 'approved') returning *`, [id, i.note ?? null])
    if (!rows[0]) throw notFound('No such request, or it was already used.')
    await mail(ctx, rows[0].email, 'Your Klyro developer request', `Hi ${rows[0].name},\n\nThanks for your interest in Klyro. We can't offer developer access for ${rows[0].company} right now.${i.note ? `\n\n${i.note}` : ''}\n\nKlyro`)
    return { request: view(rows[0]) }
  }
}
