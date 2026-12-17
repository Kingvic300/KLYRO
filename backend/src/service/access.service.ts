/** Developer access requests: saves an application, and lets staff approve or reject it. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { hashCode, mail, newCode, view } from './connect/access'
import { mails } from './email/messages'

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
    await mail(ctx, i.email, mails.devReceived(ctx.cfg.APP_URL, i.name, i.company))
    if (ctx.cfg.ADMIN_EMAIL) await mail(ctx, ctx.cfg.ADMIN_EMAIL, mails.devRequestForStaff(ctx.cfg.APP_URL, ctx.cfg.ADMIN_ORIGINS[0], { id, name: i.name, email: i.email, company: i.company, website: i.website, useCase: i.useCase, volume: i.volume }))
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
    const emailed = await mail(ctx, r0.email, mails.devApproved(ctx.cfg.APP_URL, r0.name, r0.company, code, i.note))
    return { request: view(r0), code, emailed }
  }

  async postAdminAccessRequestsByIdReject(id: string, body: Reader) {
    const ctx = this.ctx
    const i = body(z.object({ note: z.string().max(300).optional() }))
    const { rows } = await ctx.db.query(`update dev_access_requests set status = 'rejected', note = $2, code_hash = null, reviewed_at = now() where id = $1 and status in ('pending', 'approved') returning *`, [id, i.note ?? null])
    if (!rows[0]) throw notFound('No such request, or it was already used.')
    await mail(ctx, rows[0].email, mails.devRejected(ctx.cfg.APP_URL, rows[0].name, rows[0].company, i.note))
    return { request: view(rows[0]) }
  }
}
