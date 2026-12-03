import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { stellarAddress } from './stellar/actions'
import { stellarNet } from './stellar/net'
import { GRACE_DAYS, HOLD_MINUTES, LIVE, availability, normalizeUsername } from './stellar/usernames'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const price = () => ctx.cfg.USERNAME_PRICE_USDC
  return { price }
}

@Injectable()
export class UsernamesService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** The wallet behind @name. */
  async getUsernamesByName(name: string, ipHash: string) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `un:get:${ipHash}`, 120, 60)
    const n = normalizeUsername(name)
    if (!n.ok) throw notFound('No Klyro user has that username.')
    const { rows } = await ctx.db.query(`select name, address from stellar_usernames where name = $1 and ${LIVE}`, [n.name])
    if (!rows[0]) throw notFound('No Klyro user has that username.')
    return { name: rows[0].name as string, address: rows[0].address as string }
  }

  /** The username of a wallet, if it has one, and when it runs out. */
  async getUsernames(ipHash: string, query: Reader) {
    const ctx = this.ctx
    const { price } = helpers(ctx)
    await rateLimit(ctx.redis, `un:rev:${ipHash}`, 120, 60)
    const q = query(z.object({ address: stellarAddress }))
    const { rows } = await ctx.db.query(`select name, expires_at from stellar_usernames where address = $1 and ${LIVE}`, [q.address])
    return { name: (rows[0]?.name as string | undefined) ?? null, expiresAt: rows[0]?.expires_at ?? null, graceDays: GRACE_DAYS, priceUsdc: price() }
  }

  /** Whether this wallet can buy a name, and the price. */
  async getAccountsByAddressUsernameQuote(wallet: string, query: Reader) {
    const ctx = this.ctx
    const { price } = helpers(ctx)
    await rateLimit(ctx.redis, `un:q:${wallet}`, 120, 60)
    const q = query(z.object({ name: z.string().max(40) }))
    const n = normalizeUsername(q.name)
    if (!n.ok) return ({ name: q.name, available: false, reason: n.reason, priceUsdc: price() })
    const a = await availability(ctx, n.name, wallet)
    return { name: n.name, ...a, priceUsdc: price(), years: 1 }
  }

  /** * Opens an order for a name (a new one, or renewing this wallet's own): the wallet pays Klyro
   * the year's price through a payment request, and the name is granted when that confirms. */
  async postAccountsByAddressUsernameOrder(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { price } = helpers(ctx)
    const address = wallet
    const net = stellarNet(ctx)
    if (!net) throw unavailable('Usernames need the Stellar network.', 'stellar_off')
    await rateLimit(ctx.redis, `un:o:${address}`, 20, 3600)
    const i = body(z.object({ name: z.string().max(40) }))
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
    return { orderId: id, name: n.name, kind: a.renew ? 'renew' : 'buy', priceUsdc: amount, requestId, action: { type: 'transfer', asset: 'USDC', to: net.paymaster.publicKey(), amount } }
  }

  /** Gives the name up now (no refund for the rest of the year). */
  async deleteAccountsByAddressUsername(wallet: string) {
    const ctx = this.ctx
    await ctx.db.query('delete from stellar_usernames where address = $1', [wallet])
    return { ok: true }
  }
}
