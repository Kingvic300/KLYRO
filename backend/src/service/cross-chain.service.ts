import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { createTransfer, networks, publicTransfer, routes } from './cctp/transfers'
import { stellarNet } from './stellar/net'

export const crossChainCreate = z.object({ to: z.literal('base'), recipient: z.string().trim().max(64), amount: z.string().trim().max(20) })

/** Cross-chain USDC: networks, routes, and a wallet's transfers (src/service/cctp/transfers.ts). */
@Injectable()
export class CrossChainService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  networks() {
    return { networks: networks(this.ctx) }
  }

  routes(q: { from?: string; to?: string }) {
    return { routes: routes(this.ctx).filter((r) => (!q.from || r.from === q.from) && (!q.to || r.to === q.to)) }
  }

  async create(address: string, b: z.infer<typeof crossChainCreate>) {
    await rateLimit(this.ctx.redis, `xc:new:${address}`, 20, 3600)
    return createTransfer(this.ctx, address, b)
  }

  async list(address: string) {
    const { rows } = await this.ctx.db.query('select * from cctp_transfers where address = $1 order by created_at desc limit 50', [address])
    return { items: rows.map((r) => publicTransfer(r, stellarNet(this.ctx))) }
  }

  async get(address: string, id: string) {
    const r = (await this.ctx.db.query('select * from cctp_transfers where id = $1 and address = $2', [id, address])).rows[0]
    if (!r) throw notFound()
    return { transfer: publicTransfer(r, stellarNet(this.ctx)) }
  }
}
