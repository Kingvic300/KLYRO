/**
 * The Klyro ID (victor@klyro): claiming and changing it, which networks it answers for, the address it stands for on
 * each, premium names for sale, and its history. Renting a premium name is an order in usernames.service.ts.
 *
 * Who sees what: anyone can see that a name exists, its Stellar address and which networks it takes. The address on
 * any other network is given one at a time, to a signed-in Klyro wallet, for a network the owner switched on.
 */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { ApiError, bad, notFound, unauthorized, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { staffOf } from './admin/admin'
import { assertConfirmed } from './auth/confirmed'
import { PREMIUM_WORDS, fullId, normalizeUsername, parseName, tierOf, yearlyPrice } from './ids/names'
import { addressOn, idNetworks, openNetworks, type IdNetwork } from './ids/networks'
import { GRACE_DAYS, HOLD_DAYS, blocked, claim, claimsLeft, findName, live, lock, logName, release, tx } from './ids/registry'
import { event } from './stellar/events'
import { verifiedMerchants } from './stellar/merchants'

const networksField = z.array(z.string().max(20)).max(20)
const shown = (n: IdNetwork) => ({ id: n.id, name: n.name, assets: n.assets, addressType: n.addressType })
interface Row { id: string; name: string; address: string; tier: 'standard' | 'premium'; status: string; renewal_usdc: string | null; networks: string[]; expires_at: Date | number; created_at: Date }

@Injectable()
export class UniversalIdService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private async row(address: string) {
    return (await this.ctx.db.query<Row>(`select * from stellar_usernames where address = $1 and (status = 'suspended' or ${live()})`, [address])).rows[0] ?? null
  }

  /** Keeps only networks this deployment runs. Stellar is always on: it is the account itself. */
  private pick(ids: string[]) {
    const known = new Set(idNetworks(this.ctx).map((n) => n.id))
    const wrong = ids.find((x) => !known.has(x))
    if (wrong) throw bad('Klyro does not run that network.', 'unknown_network')
    return ['stellar', ...new Set(ids.filter((x) => x !== 'stellar'))]
  }

  /** GET /v1/ids/:name: the public card. No address but the Stellar one. */
  async card(name: string, ipHash: string) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `id:card:${ipHash}`, 60, 60)
    const n = parseName(name)
    const u = n.ok ? await findName(ctx.db, n.name) : null
    if (!u) throw notFound('No Klyro user has that ID.')
    const [row, nets, shops] = await Promise.all([this.row(u.address), openNetworks(ctx), verifiedMerchants(ctx, [u.address])])
    const shop = shops.get(u.address)
    return {
      id: fullId(u.name),
      name: u.name,
      was: u.was ? fullId(u.was) : null,
      address: u.address,
      tier: row?.tier ?? 'standard',
      networks: nets.filter((x) => row?.networks.includes(x.id)).map(shown),
      business: shop ? { name: shop.name, category: shop.category, website: shop.website, logoUrl: shop.logoUrl } : null,
    }
  }

  /** The address `name` stands for on one network, for a signed-in wallet about to pay it. */
  async resolve(caller: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `id:res:${caller}`, 120, 3600)
    const q = query(z.object({ name: z.string().max(40), network: z.string().max(20), asset: z.string().max(12).optional() }))
    const n = parseName(q.name)
    const u = n.ok ? await findName(ctx.db, n.name) : null
    if (!u) throw notFound('No Klyro user has that ID.')
    const row = await this.row(u.address)
    const net = idNetworks(ctx).find((x) => x.id === q.network)
    if (!net) throw bad('Klyro does not run that network.', 'unknown_network')
    if (!row?.networks.includes(net.id)) throw new ApiError(404, 'network_not_accepted', `${fullId(u.name)} does not take payments on ${net.name}. Pick another network.`)
    if (!(await openNetworks(ctx)).some((x) => x.id === net.id)) throw unavailable(`Klyro has paused ${net.name} for now. Pick another network.`, 'chain_paused')
    const asset = q.asset?.toUpperCase()
    if (asset && !net.assets.includes(asset)) throw bad(`${asset} can't be received on ${net.name}. It takes ${net.assets.join(', ')}.`, 'asset_not_supported')
    let address: string | null
    try {
      address = await addressOn(ctx, net, u.address)
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message, network: net.id }, 'id address not read')
      throw unavailable(`${net.name} is not answering, so the address could not be checked. Try again in a moment.`, 'network_unreachable')
    }
    if (!address) throw new ApiError(404, 'no_address', `${fullId(u.name)} has not set up ${net.name} yet. Pick another network.`)
    return { id: fullId(u.name), name: u.name, was: u.was ? fullId(u.was) : null, network: net.id, networkName: net.name, assets: net.assets, address, addressType: net.addressType, memo: null }
  }

  /** The signed-in wallet's own ID, every network with its address, and what it can still change. */
  async mine(wallet: string) {
    const ctx = this.ctx
    const [row, open, holds, left, shops, order] = await Promise.all([
      this.row(wallet),
      openNetworks(ctx),
      ctx.db.query<{ name: string; until: Date }>('select name, until from username_holds where address = $1 and forwards and until > now() order by until desc', [wallet]),
      claimsLeft(ctx.db, wallet),
      verifiedMerchants(ctx, [wallet]),
      ctx.db.query(`select o.id, o.name, o.kind, o.months, o.price_usdc, p.expires_at from username_orders o join payment_requests p on p.id = o.request_id where o.address = $1 and o.status = 'awaiting_payment' and p.status = 'open' and p.expires_at > now() order by o.created_at desc limit 1`, [wallet]),
    ])
    const networks = await Promise.all(
      idNetworks(ctx).map(async (n) => {
        const base = { ...shown(n), on: !!row?.networks.includes(n.id), locked: n.id === 'stellar', paused: !open.some((x) => x.id === n.id) }
        try {
          const address = await addressOn(ctx, n, wallet)
          return { ...base, address, state: address ? ('ready' as const) : ('not_set_up' as const) }
        } catch (e) {
          ctx.log.warn({ err: (e as Error).message, network: n.id }, 'id address not read')
          return { ...base, address: null, state: 'unreachable' as const }
        }
      }),
    )
    const o = order.rows[0]
    return {
      id: row
        ? {
            id: fullId(row.name),
            name: row.name,
            tier: row.tier,
            status: row.status,
            since: row.created_at,
            expiresAt: row.expires_at instanceof Date ? row.expires_at : null,
            renewalUsdc: row.tier === 'premium' ? (row.renewal_usdc ?? ctx.cfg.USERNAME_YEARLY_USDC) : null,
          }
        : null,
      networks,
      business: shops.has(wallet),
      forwarding: holds.rows.map((h) => ({ id: fullId(h.name), until: h.until })),
      openOrder: o ? { id: o.id, name: fullId(o.name), kind: o.kind, months: o.months, priceUsdc: o.price_usdc, expiresAt: o.expires_at } : null,
      changesLeft: left,
      graceDays: GRACE_DAYS,
      holdDays: HOLD_DAYS,
    }
  }

  /** Claims a free ID, or changes to one. Changing needs a passkey confirmation from the last few minutes, and `replace`. */
  async claim(wallet: string, ipHash: string, authorization: string | undefined, body: Reader) {
    const ctx = this.ctx
    const i = body(z.object({ name: z.string().max(40), networks: networksField.optional(), replace: z.boolean().default(false) }))
    const n = normalizeUsername(i.name)
    if (!n.ok) throw bad(n.reason, 'invalid_username')
    if (tierOf(n.name) === 'premium') throw new ApiError(402, 'premium_name', `${fullId(n.name)} is a premium ID. It costs ${yearlyPrice(ctx.cfg, n.name)} USDC a year.`)
    const has = await this.row(wallet)
    if (has) {
      if (!i.replace) throw new ApiError(409, 'has_id', `This replaces ${fullId(has.name)}. Confirm that first.`)
      await assertConfirmed(ctx, authorization)
    }
    await rateLimit(ctx.redis, `id:claim:${wallet}`, 20, 3600)
    // Many wallets made to grab names: people behind one mobile network share an address, so this is loose.
    await rateLimit(ctx.redis, `id:claim:ip:${ipHash}`, 30, 86_400)
    await claim(ctx, { address: wallet, name: n.name, networks: i.networks && this.pick(i.networks), ipHash })
    return this.mine(wallet)
  }

  /** Which networks the ID answers for. */
  async setNetworks(wallet: string, ipHash: string, authorization: string | undefined, body: Reader) {
    const ctx = this.ctx
    const networks = this.pick(body(z.object({ networks: networksField })).networks)
    await rateLimit(ctx.redis, `id:nets:${wallet}`, 60, 3600)
    const before = await this.row(wallet)
    if (!before) throw notFound('Claim a Klyro ID first.')
    // Switching one off only hides an address. Switching one on shows it to others, so that is confirmed.
    if (networks.some((x) => !before.networks.includes(x))) await assertConfirmed(ctx, authorization)
    await tx(ctx, async (db) => {
      await lock(db, wallet)
      const { rowCount } = await db.query('update stellar_usernames set networks = $2, updated_at = now() where address = $1', [wallet, networks])
      if (!rowCount) throw notFound('Claim a Klyro ID first.')
      await logName(db, { address: wallet, name: before.name, action: 'networks', detail: { from: before.networks, to: networks }, ipHash })
    })
    return this.mine(wallet)
  }

  async giveUp(wallet: string, ipHash: string, authorization: string | undefined) {
    const row = await this.row(wallet)
    if (row?.status === 'suspended') throw new ApiError(403, 'id_suspended', 'Your Klyro ID is suspended. Write to support to sort it out.')
    await assertConfirmed(this.ctx, authorization)
    await release(this.ctx, wallet, ipHash)
    return this.mine(wallet)
  }

  /** Calls off a premium order nobody has paid. Closing its request in the same statement means it can no longer be paid. */
  async cancelOrder(wallet: string, id: string) {
    const { rows } = await this.ctx.db.query<{ name: string }>(
      `with r as (
         update payment_requests p set status = 'cancelled' from username_orders o
          where o.id = $1 and o.address = $2 and o.status = 'awaiting_payment' and p.id = o.request_id and p.status in ('open', 'expired') returning p.id)
       update username_orders o set status = 'cancelled', updated_at = now() from r where o.request_id = r.id and o.status = 'awaiting_payment' returning o.name`,
      [id, wallet],
    )
    if (!rows[0]) throw bad('This order can no longer be cancelled: it is being paid or already closed.', 'not_cancellable')
    await event(this.ctx, { address: wallet, kind: 'username', title: `Order for ${fullId(rows[0].name)} cancelled` })
    return { ok: true }
  }

  /** Premium names still for sale, with their price for a year. With `q`, the names that contain it, and `q` itself. */
  async premium(wallet: string, query: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `id:prem:${wallet}`, 60, 60)
    const q = query(z.object({ q: z.string().max(40).optional() })).q
    const typed = q ? normalizeUsername(q) : null
    const text = q ? q.toLowerCase().replace(/^@/, '').replace(/@klyro$/, '').replace(/[^a-z0-9_]/g, '') : ''
    const names = [...new Set([...(typed?.ok && tierOf(typed.name) === 'premium' ? [typed.name] : []), ...PREMIUM_WORDS.filter((w) => w.includes(text))])].slice(0, 40)
    const free = await Promise.all(names.map(async (name) => ((await blocked(ctx.db, name, wallet)) ? null : { name, id: fullId(name), yearlyUsdc: yearlyPrice(ctx.cfg, name)! })))
    return {
      items: free.filter((x): x is NonNullable<typeof x> => !!x).slice(0, 24),
      prices: { three: ctx.cfg.ID_PRICE_3_USDC, four: ctx.cfg.ID_PRICE_4_USDC, word: ctx.cfg.ID_PRICE_WORD_USDC },
      years: [1, 2, 3],
    }
  }

  async history(wallet: string) {
    const { rows } = await this.ctx.db.query('select id, name, action, detail, at from username_events where address = $1 order by at desc, id desc limit 50', [wallet])
    return { items: rows.map((r) => ({ id: String(r.id), name: fullId(r.name), action: r.action as string, detail: r.detail, at: r.at as Date })) }
  }

  /** Staff: stop a name that poses as someone else from being paid, or put it back. */
  async setStatus(name: string, authorization: string | undefined, body: Reader) {
    const ctx = this.ctx
    const staff = (await staffOf(ctx, authorization))?.email
    if (!staff) throw unauthorized('Staff only.')
    const i = body(z.object({ status: z.enum(['active', 'suspended']), reason: z.string().trim().min(3).max(300) }))
    const n = parseName(name)
    const row = n.ok
      ? await tx(ctx, async (db) => {
          const r = (await db.query<{ address: string; name: string }>('update stellar_usernames set status = $2, updated_at = now() where name = $1 and status <> $2 returning address, name', [n.name, i.status])).rows[0]
          if (r) await logName(db, { address: r.address, name: r.name, action: i.status === 'suspended' ? 'suspended' : 'restored', detail: { reason: i.reason }, staff })
          return r
        })
      : null
    if (!row) throw notFound('No ID by that name, or nothing to change.')
    await event(ctx, { address: row.address, kind: 'username', title: i.status === 'suspended' ? `${fullId(row.name)} was suspended by Klyro` : `${fullId(row.name)} works again` })
    return { ok: true }
  }
}
