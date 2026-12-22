/** @username routes the app and other clients have always used: look up, quote, order (premium names), give up. The rest of a Klyro ID is in universal-id.service.ts. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { fromUnits, stellarAddress, toUnits } from './stellar/actions'
import { stellarNet } from './stellar/net'
import { HOLD_MINUTES, RENT_MONTHS, availability } from './stellar/usernames'
import { fullId, normalizeUsername, parseName, tierOf, yearlyPrice } from './ids/names'
import { assertConfirmed } from './auth/confirmed'
import { GRACE_DAYS, findName, live, release } from './ids/registry'
import { idNetworks } from './ids/networks'

/** The price of `months` (whole years only) at a yearly price, exact to the stroop. */
export const rentFor = (yearly: string, months: number) => fromUnits((toUnits(yearly) * BigInt(months)) / 12n)

/** A year of `name` for this wallet: what it bought it at when renewing, else today's price. Null when it is free. */
export async function yearlyFor(ctx: Ctx, name: string, address: string): Promise<string | null> {
  const mine = (await ctx.db.query<{ tier: string; renewal_usdc: string | null }>('select tier, renewal_usdc from stellar_usernames where name = $1 and address = $2', [name, address])).rows[0]
  if (mine) return mine.tier === 'premium' ? (mine.renewal_usdc ?? ctx.cfg.USERNAME_YEARLY_USDC) : null
  return yearlyPrice(ctx.cfg, name)
}

@Injectable()
export class UsernamesService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** The wallet behind @name. `was` is set when the name typed is one its owner has since changed. */
  async getUsernamesByName(name: string, ipHash: string) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `un:get:${ipHash}`, 120, 60)
    const n = parseName(name)
    const u = n.ok ? await findName(ctx.db, n.name) : null
    if (!u) throw notFound('No Klyro user has that ID.')
    return u
  }

  /** The username of a wallet, if it has one, and when it runs out (null: never). */
  async getUsernames(ipHash: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `un:rev:${ipHash}`, 120, 60)
    const q = query(z.object({ address: stellarAddress }))
    const { rows } = await ctx.db.query(`select name, tier, renewal_usdc, expires_at from stellar_usernames where address = $1 and ${live()}`, [q.address])
    const u = rows[0]
    const ends = u?.expires_at instanceof Date ? (u.expires_at as Date) : null
    return {
      name: (u?.name as string | undefined) ?? null,
      tier: (u?.tier as 'standard' | 'premium' | undefined) ?? null,
      expiresAt: ends,
      graceDays: GRACE_DAYS,
      priceUsdc: u?.tier === 'premium' ? ((u.renewal_usdc as string | null) ?? ctx.cfg.USERNAME_YEARLY_USDC) : '0',
      per: 'year' as const,
      months: RENT_MONTHS,
    }
  }

  /** Whether this wallet can have a name, its tier, and its price for a year ('0' when free). */
  async getAccountsByAddressUsernameQuote(wallet: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `un:q:${wallet}`, 120, 60)
    const q = query(z.object({ name: z.string().max(40) }))
    const parsed = parseName(q.name)
    // A name this wallet already has is fine to renew, whatever today's rules say about it.
    const own = parsed.ok && (await ctx.db.query('select 1 from stellar_usernames where name = $1 and address = $2', [parsed.name, wallet])).rowCount
    const n = own ? parsed : normalizeUsername(q.name)
    if (!n.ok) return { name: q.name, available: false, reason: n.reason, priceUsdc: '0' }
    const a = await availability(ctx, n.name, wallet)
    const price = await yearlyFor(ctx, n.name, wallet)
    return { name: n.name, id: fullId(n.name), tier: price === null ? 'standard' : 'premium', ...a, priceUsdc: price ?? '0', per: 'year' as const, months: RENT_MONTHS }
  }

  /**
   * Opens an order for a premium name (a new one, or renewing this wallet's own): the wallet pays Klyro for 1 to 3
   * years through a payment request, and the name is granted only when that payment confirms on-chain.
   */
  async postAccountsByAddressUsernameOrder(wallet: string, body: Reader) {
    const ctx = this.ctx
    const address = wallet
    const net = stellarNet(ctx)
    if (!net) throw unavailable('Klyro IDs need the Stellar network.', 'stellar_off')
    await rateLimit(ctx.redis, `un:o:${address}`, 20, 3600)
    const i = body(z.object({ name: z.string().max(40), months: z.number().int().default(12), networks: z.array(z.string().max(20)).max(20).optional() }))
    if (!(RENT_MONTHS as readonly number[]).includes(i.months)) throw bad('Rent a premium ID for 1, 2 or 3 years (12, 24 or 36 months).', 'invalid_months')
    const parsed = parseName(i.name)
    const mine = parsed.ok ? (await ctx.db.query<{ status: string }>('select status from stellar_usernames where name = $1 and address = $2', [parsed.name, address])).rows[0] : undefined
    const n = mine ? parsed : normalizeUsername(i.name)
    if (!n.ok) throw bad(n.reason, 'invalid_username')
    const suspended = (await ctx.db.query(`select 1 from stellar_usernames where address = $1 and status = 'suspended'`, [address])).rowCount
    if (suspended) throw new ApiError(403, 'id_suspended', 'Your Klyro ID is suspended. Write to support to sort it out.')
    const yearly = await yearlyFor(ctx, n.name, address)
    if (yearly === null) throw bad(mine ? `${fullId(n.name)} is yours for good. There is nothing to renew.` : `${fullId(n.name)} is free. Refresh Klyro and claim it without paying.`, 'free_name')
    const a = await availability(ctx, n.name, address)
    if (!a.available) throw new ApiError(409, 'username_taken', a.reason)
    const known = new Set(idNetworks(ctx).map((x) => x.id))
    const networks = i.networks ? ['stellar', ...new Set(i.networks.filter((x) => x !== 'stellar' && known.has(x)))] : null
    const id = `un_${randomToken(8)}`
    const requestId = randomToken(9)
    const amount = rentFor(yearly, i.months)
    const span = `${i.months / 12} year${i.months === 12 ? '' : 's'}`
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5, now() + make_interval(mins => $6))`, [
      requestId,
      net.name,
      net.paymaster.publicKey(),
      amount,
      `Klyro ID ${fullId(n.name)}, ${span}`,
      HOLD_MINUTES,
    ])
    const kind = a.renew ? 'renew' : 'buy'
    await ctx.db.query(`insert into username_orders (id, address, name, kind, price_usdc, yearly_usdc, months, networks, request_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, address, n.name, kind, amount, yearly, i.months, networks, requestId])
    return { orderId: id, name: n.name, tier: tierOf(n.name), kind, months: i.months, priceUsdc: amount, yearlyUsdc: yearly, requestId, action: { type: 'transfer', asset: 'USDC', to: net.paymaster.publicKey(), amount } }
  }

  /** Gives the name up now (no refund for the rest of the rent). */
  async deleteAccountsByAddressUsername(wallet: string, ipHash: string, authorization: string | undefined) {
    await assertConfirmed(this.ctx, authorization)
    await release(this.ctx, wallet, ipHash)
    return { ok: true }
  }
}
