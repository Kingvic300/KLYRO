/** @username routes: look up, quote, order and release. */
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
import { GRACE_DAYS, HOLD_MINUTES, LIVE, RENT_MONTHS, availability, normalizeUsername } from './stellar/usernames'
import { fromUnits, toUnits } from './stellar/actions'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  /** The yearly rent, in USDC. */
  const price = () => ctx.cfg.USERNAME_YEARLY_USDC
  /** The rent for `months` (whole years only), exact to the stroop. */
  const rent = (months: number) => fromUnits((toUnits(ctx.cfg.USERNAME_YEARLY_USDC) * BigInt(months)) / 12n)
  return { price, rent }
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
    return { name: (rows[0]?.name as string | undefined) ?? null, expiresAt: rows[0]?.expires_at ?? null, graceDays: GRACE_DAYS, priceUsdc: price(), per: 'year' as const, months: RENT_MONTHS }
  }

  /** Whether this wallet can rent a name, and the monthly rent. */
  async getAccountsByAddressUsernameQuote(wallet: string, query: Reader) {
    const ctx = this.ctx
    const { price } = helpers(ctx)
    await rateLimit(ctx.redis, `un:q:${wallet}`, 120, 60)
    const q = query(z.object({ name: z.string().max(40) }))
    const n = normalizeUsername(q.name)
    if (!n.ok) return ({ name: q.name, available: false, reason: n.reason, priceUsdc: price() })
    const a = await availability(ctx, n.name, wallet)
    return { name: n.name, ...a, priceUsdc: price(), per: 'year' as const, months: RENT_MONTHS }
  }

  /** * Opens an order for a name (a new one, or renewing this wallet's own): the wallet pays Klyro
   * the rent for 1 to 3 years through a payment request, and the name is granted when that confirms. */
  async postAccountsByAddressUsernameOrder(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { rent } = helpers(ctx)
    const address = wallet
    const net = stellarNet(ctx)
    if (!net) throw unavailable('Usernames need the Stellar network.', 'stellar_off')
    await rateLimit(ctx.redis, `un:o:${address}`, 20, 3600)
    const i = body(z.object({ name: z.string().max(40), months: z.number().int().default(12) }))
    if (!(RENT_MONTHS as readonly number[]).includes(i.months)) throw bad('Rent a username for 1, 2 or 3 years (12, 24 or 36 months).', 'invalid_months')
    const n = normalizeUsername(i.name)
    if (!n.ok) throw bad(n.reason, 'invalid_username')
    const a = await availability(ctx, n.name, address)
    if (!a.available) throw new ApiError(409, 'username_taken', a.reason)
    const id = `un_${randomToken(8)}`
    const requestId = randomToken(9)
    const amount = rent(i.months)
    const span = `${i.months / 12} year${i.months === 12 ? '' : 's'}`
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5, now() + make_interval(mins => $6))`, [
      requestId,
      net.name,
      net.paymaster.publicKey(),
      amount,
      `Klyro username @${n.name}, ${span}`,
      HOLD_MINUTES,
    ])
    await ctx.db.query(`insert into username_orders (id, address, name, kind, price_usdc, months, request_id) values ($1,$2,$3,$4,$5,$6,$7)`, [id, address, n.name, a.renew ? 'renew' : 'buy', amount, i.months, requestId])
    return { orderId: id, name: n.name, kind: a.renew ? 'renew' : 'buy', months: i.months, priceUsdc: amount, requestId, action: { type: 'transfer', asset: 'USDC', to: net.paymaster.publicKey(), amount } }
  }

  /** Gives the name up now (no refund for the rest of the rent). */
  async deleteAccountsByAddressUsername(wallet: string) {
    const ctx = this.ctx
    await ctx.db.query('delete from stellar_usernames where address = $1', [wallet])
    return { ok: true }
  }
}
