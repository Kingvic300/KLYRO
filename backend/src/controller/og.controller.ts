import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import { InjectCtx } from '../configuration/ctx'
import type { Ctx } from '../configuration/context'
import { RateLimit } from '../guards/auth.guards'
import { parseName } from '../service/ids/names'
import { findName } from '../service/ids/registry'
import { cardFor, cardHtml } from '../service/og'

/** The page a chat app reads to show a link's preview. The web server sends crawlers here; people never see it. */
@Controller('v1/og')
export class OgController {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  @Get()
  @UseGuards(RateLimit('og', 240, 60))
  async get(@Query('p') p: string | undefined, @Query('ref') ref: string | undefined, @Query('to') to: string | undefined, @Res() res: Response) {
    const ctx = this.ctx
    const path = typeof p === 'string' && p.startsWith('/') && p.length <= 200 ? p : '/'
    const query = new URLSearchParams()
    if (typeof ref === 'string' && ref.length <= 100) query.set('ref', ref)
    if (typeof to === 'string' && to.length <= 100) query.set('to', to)
    const { card, url } = await cardFor(path, query, {
      pay: async (id) => {
        const { rows } = await ctx.db.query(`select amount, asset, memo, case when status = 'open' and expires_at < now() then 'expired' else status end as status, to_address from payment_requests where id = $1`, [id])
        const r = rows[0]
        return r ? { amount: r.amount, asset: r.asset, memo: r.memo, status: r.status, to: r.to_address } : null
      },
      name: async (typed) => {
        const n = parseName(typed)
        return n.ok ? ((await findName(ctx.db, n.name))?.name ?? null) : null
      },
      receipt: async (hash) => {
        const { rows } = await ctx.db.query(`select title from stellar_events where tx_hash = $1 and kind = 'transfer' order by id limit 1`, [hash])
        return rows[0]?.title ?? null
      },
    }).catch(() => ({ card: { title: 'Klyro', description: 'Open this link in Klyro.', image: 'default' as const }, url: '/' }))
    const app = ctx.cfg.APP_URL.replace(/\/$/, '')
    res.status(200).type('html').set('Cache-Control', 'public, max-age=300').send(cardHtml(card, app, `${app}${url}`))
  }
}
