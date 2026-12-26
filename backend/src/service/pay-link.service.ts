/**
 * Paying a Klyro ID from any wallet, with no Klyro account: what the page at /pay/<name> shows, and Stellar's own naming
 * protocol (SEP-2 federation, victor*klyro.usestakesync.xyz).
 *
 * Two ways in. On a network the ID takes, the sender gets the owner's own address and pays it directly. For a coin on
 * any other network, NEAR Intents gives a one-time address and the owner receives USDC on Stellar (stellar/bridge-in.ts).
 * Neither needs a sign-in, so both are rate limited, and nothing here can move the owner's money.
 */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { ApiError, bad, notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { fullId } from './ids/names'
import { openNetworks } from './ids/networks'
import { holderOf, publicNetworks, resolveOn } from './ids/resolve'
import { bridgeOff } from './stellar/bridge'
import { publicIn, quoteIn, refreshIn, sources } from './stellar/bridge-in'
import { depositFor } from './stellar/deposits'
import { verifiedMerchants } from './stellar/merchants'

/** One-time addresses from links still waiting for a deposit, across everyone. Each is checked with the bridge until it runs out. */
const MAX_WAITING = 300

@Injectable()
export class PayLinkService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** GET /v1/ids/:name/pay: who is being paid, and every coin and network it can be done with. No addresses. */
  async page(name: string, ipHash: string) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `id:pay:${ipHash}`, 60, 60)
    const u = await holderOf(ctx, name)
    const off = bridgeOff(ctx)
    const [nets, shops, list] = await Promise.all([
      openNetworks(ctx),
      verifiedMerchants(ctx, [u.address]),
      // Without the converter the direct networks still work.
      off ? [] : sources(ctx).catch((e: Error) => (ctx.log.warn({ err: e.message }, 'converter coins not read'), [])),
    ])
    const shop = shops.get(u.address)
    const takes = publicNetworks(u.row)
    return {
      id: fullId(u.name),
      name: u.name,
      was: u.was ? fullId(u.was) : null,
      business: shop ? { name: shop.name, category: shop.category, website: shop.website, logoUrl: shop.logoUrl } : null,
      networks: nets.filter((x) => takes.includes(x.id)).map((n) => ({ id: n.id, name: n.name, assets: n.assets, addressType: n.addressType, chainId: n.chainId ?? null, tokens: n.tokens ?? {} })),
      convert: { available: list.length > 0, into: 'USDC', sources: list, feeBps: ctx.cfg.STELLAR_BRIDGE_FEE_BPS, flatUsdc: ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC },
    }
  }

  /**
   * GET /v1/ids/:name/pay/:network: the address to pay there. On Stellar most wallets and every exchange can only pay a
   * G address, so `deposit` is Klyro's deposit account and this wallet's memo; Klyro passes it on within about a minute.
   */
  async address(name: string, network: string, ipHash: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `id:payto:${ipHash}`, 60, 600)
    const { asset } = query(z.object({ asset: z.string().max(12).optional() }))
    const r = await resolveOn(ctx, { name, network, asset }, true)
    const deposit = r.network === 'stellar' ? await depositFor(ctx, r.address) : null
    return { ...r, deposit }
  }

  /** POST /v1/ids/:name/pay/convert: a one-time address for a coin the ID has no account for. */
  async convert(name: string, ipHash: string, body: Reader) {
    const ctx = this.ctx
    const i = body(z.object({ sourceAsset: z.string().max(200), amount: z.string().trim().max(30).optional(), refundTo: z.string().trim().max(120) }))
    const u = await holderOf(ctx, name)
    await rateLimit(ctx.redis, `id:conv:ip:${ipHash}`, 10, 3600)
    await rateLimit(ctx.redis, `id:conv:${u.address}`, 60, 3600)
    const waiting = (await ctx.db.query<{ n: number }>(`select count(*)::int as n from bridge_in_orders b where via_link and status = 'awaiting_deposit' and deadline > now() and not exists (select 1 from app_swaps s where s.bridge_in_id = b.id)`)).rows[0]!.n
    if (waiting >= MAX_WAITING) throw new ApiError(429, 'busy', 'Too many people are doing this right now. Try again in a few minutes, or pay on a network that needs no conversion.')
    return quoteIn(ctx, u.address, i, true)
  }

  /** GET /v1/pay-orders/:id: where a one-time address is. Only for ones made from a link; the id is the secret. */
  async order(id: string, ipHash: string) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `id:order:${ipHash}`, 60, 60)
    const row = (await ctx.db.query('select * from bridge_in_orders where id = $1 and via_link', [id])).rows[0]
    if (!row) throw notFound()
    return { order: publicIn(bridgeOff(ctx) ? row : await refreshIn(ctx, row).catch(() => row)) }
  }

  /** SEP-2: victor*<this domain> → the deposit account and memo, for any Stellar wallet that reads federation addresses. */
  async federation(ipHash: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `fed:${ipHash}`, 60, 60)
    const { q, type } = query(z.object({ q: z.string().max(120), type: z.string().max(20) }))
    if (type !== 'name') throw new ApiError(501, 'not_supported', 'Only lookups by name are supported.')
    const domain = new URL(ctx.cfg.APP_URL).hostname
    const cut = q.lastIndexOf('*')
    if (cut < 1 || q.slice(cut + 1).toLowerCase() !== domain) throw notFound(`This server answers for *${domain} only.`)
    const u = await holderOf(ctx, q.slice(0, cut))
    if (!(await openNetworks(ctx)).some((n) => n.id === 'stellar')) throw bad('Payments on Stellar are paused.', 'chain_paused')
    const d = await depositFor(ctx, u.address)
    if (!d) throw notFound('Deposits by address and memo are not set up on this deployment.')
    return { stellar_address: `${u.name}*${domain}`, account_id: d.address, memo_type: 'id', memo: d.memo }
  }
}
