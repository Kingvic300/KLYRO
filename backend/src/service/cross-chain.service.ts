import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { createTransfer, networkFee, networks, publicTransfer, routeFor, routes, swapQuote } from './cctp/transfers'
import { injectiveIn } from './cctp/injective-in'
import { stellarNet } from './stellar/net'
import { EVM_CHAINS, type EvmChain } from '../gateway/base'
import { cached } from '../gateway/market'

export const crossChainCreate = z.object({ to: z.enum(EVM_CHAINS as [EvmChain, ...EvmChain[]]), recipient: z.string().trim().max(64), amount: z.string().trim().max(20), swap: z.object({ minOut: z.string().regex(/^\d{1,15}(\.\d{1,18})?$/) }).optional() })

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

  /** The destination's gas in USDC right now, as a transfer would be charged it. */
  async fee(to: string) {
    routeFor(this.ctx, 'stellar', to, 'USDC')
    return { to, networkFee: await cached(this.ctx, `xc:fee:${to}`, 30, () => networkFee(this.ctx, to as EvmChain)), feeBps: this.ctx.cfg.CCTP_FEE_BPS, flatUsdc: this.ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC }
  }

  /** A price for USDC into that network's own coin, delivered there, with every fee. Nothing is created. */
  async swapPrice(to: string, amount: string) {
    const { out: _, ...q } = await cached(this.ctx, `xc:swap:${to}:${amount}`, 5, () => swapQuote(this.ctx, to, amount).then((r) => ({ ...r, out: r.out.toString() })))
    return q
  }

  async create(address: string, b: z.infer<typeof crossChainCreate>) {
    await rateLimit(this.ctx.redis, `xc:new:${address}`, 20, 3600)
    return createTransfer(this.ctx, address, b)
  }

  injective(address: string) {
    return injectiveIn(this.ctx, address)
  }

  /** A naira purchase's transfer is shown with the purchase, not here as well. */
  async list(address: string) {
    const { rows } = await this.ctx.db.query(`select * from cctp_transfers where address = $1 and request_id not like 'buy:%' order by created_at desc limit 50`, [address])
    return { items: rows.map((r) => publicTransfer(r, stellarNet(this.ctx))) }
  }

  async get(address: string, id: string) {
    const r = (await this.ctx.db.query('select * from cctp_transfers where id = $1 and address = $2', [id, address])).rows[0]
    if (!r) throw notFound()
    return { transfer: publicTransfer(r, stellarNet(this.ctx)) }
  }
}
