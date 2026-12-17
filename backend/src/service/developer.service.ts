/** Whether a wallet is an approved developer, and redeeming an invite code. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { bad } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { hashCode, isDeveloper } from './connect/access'

@Injectable()
export class DeveloperService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getAccountsByAddressDeveloper(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select company, approved_at from dev_accounts where address = $1', [wallet])
    return { approved: !!rows[0], company: rows[0]?.company ?? null, since: rows[0]?.approved_at ?? null }
  }

  async postAccountsByAddressDeveloper(wallet: string, body: Reader) {
    const ctx = this.ctx
    const address = wallet
    await rateLimit(ctx.redis, `dcode:${address}`, 10, 3600) // codes can't be guessed by brute force
    const i = body(z.object({ code: z.string().trim().min(6).max(20) }))
    if (await isDeveloper(ctx, address)) return ({ approved: true })
    const { rows } = await ctx.db.query(
      `update dev_access_requests set status = 'redeemed', redeemed_by = $2, redeemed_at = now(), code_hash = null
       where code_hash = $1 and status = 'approved' and code_expires > now() returning id, company`,
      [hashCode(i.code), address],
    )
    if (!rows[0]) throw bad('That invite code is not valid, was already used or has expired.', 'bad_code')
    await ctx.db.query('insert into dev_accounts (address, request_id, company) values ($1,$2,$3) on conflict (address) do nothing', [address, rows[0].id, rows[0].company])
    return { approved: true, company: rows[0].company }
  }
}
