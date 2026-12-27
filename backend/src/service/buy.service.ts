import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { event } from './stellar/events'
import { onrampOff, openOrder, refresh } from './stellar/onramp'
import { btcDepositSent } from './stellar/bridge-in'
import { btcBalance, btcBroadcast, btcSpendsFrom, btcFees, btcOff, btcSendFee, btcUtxos, validBtcAddress } from '../gateway/btc'
import { identityOf } from './identity.service'
import { injectiveTransfer } from './stellar/buy-injective'
import { injectiveAddress } from './injective-address'
import { assertRouteCap, btcAddressOf, buyDestinations, buyOff, buyQuote, findDestination, publicBuy } from './stellar/buy'

/** Buy any token with naira: options, a quote, the order, and its one status (service/stellar/buy.ts). */
@Injectable()
export class BuyService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private on() {
    const why = onrampOff(this.ctx)
    if (why) throw unavailable(why, 'onramp_off')
  }

  /** What this account can buy: dollars on Stellar always, other tokens where a route is live. */
  async options(address: string) {
    const ctx = this.ctx
    const why = onrampOff(ctx)
    if (why) return { enabled: false, reason: why, destinations: [] }
    const destinations = buyOff(ctx) ? [] : await buyDestinations(ctx, address).catch(() => [])
    return { enabled: true, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_ONRAMP_MAX_NGN, destinations: destinations.map(({ priceUsd: _p, token: _t, ...d }) => d) }
  }

  async quote(address: string, body: Reader) {
    const ctx = this.ctx
    this.on()
    await rateLimit(ctx.redis, `buy:q:${address}`, 60, 3600)
    const i = body(z.object({ amountNgn: z.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_ONRAMP_MAX_NGN), destAsset: z.string().max(200), recipient: z.string().trim().max(100).optional() }))
    return buyQuote(ctx, address, i.amountNgn, i.destAsset, i.recipient)
  }

  async create(address: string, body: Reader) {
    const ctx = this.ctx
    this.on()
    await rateLimit(ctx.redis, `onramp:q:${address}`, 10, 3600)
    const i = body(z.object({ amountNgn: z.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_ONRAMP_MAX_NGN), destAsset: z.string().max(200), recipient: z.string().trim().max(100).optional() }))
    const cust = (await ctx.db.query('select customer_ref, verified_at from linq_customers where address = $1', [address])).rows[0]
    if (!cust?.verified_at) throw new ApiError(400, 'customer_not_verified', 'Verify your NIN before buying with naira.')
    // Checked before the order opens: the token must be deliverable to this account now.
    const d = await findDestination(ctx, address, i.destAsset, i.recipient)
    if (d.typed) d.recipient = injectiveAddress(i.recipient ?? '')
    assertRouteCap(ctx, d, i.amountNgn)
    const row = await openOrder(ctx, { linqRef: cust.customer_ref, amountNgn: i.amountNgn, deliverTo: address, dest: d })
    await event(ctx, { address, kind: 'onramp', title: `Buying ${d.symbol} on ${d.chainName} with ₦${row.amount_ngn}`, detail: { orderId: row.id, chain: d.chain, symbol: d.symbol, recipient: d.recipient } })
    return { order: publicBuy(row, null) }
  }

  async list(address: string) {
    const { rows } = await this.ctx.db.query(
      `select o.*, to_jsonb(b) as bridge, to_jsonb(t) as transfer from onramp_orders o left join bridge_orders b on b.id = o.bridge_id left join cctp_transfers t on t.request_id = 'buy:' || o.id where o.address = $1 and o.app_id is null order by o.created_at desc limit 50`,
      [address],
    )
    return { items: rows.map((r) => publicBuy(r, r.bridge, r.transfer)) }
  }

  async get(address: string, id: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from onramp_orders where id = $1 and address = $2 and app_id is null', [id, address])
    if (!rows[0]) throw notFound()
    const o = onrampOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    const b = o.bridge_id ? (await ctx.db.query('select * from bridge_orders where id = $1', [o.bridge_id])).rows[0] ?? null : null
    return { order: publicBuy(o, b, await injectiveTransfer(ctx, o)) }
  }

  /** The Bitcoin address this account registered, and what is at it. */
  async btc(address: string) {
    const ctx = this.ctx
    const why = btcOff(ctx)
    if (why) return { enabled: false, reason: why, address: null, sats: 0, pendingSats: 0 }
    const who = await identityOf(ctx, address)
    const a = who ? await btcAddressOf(ctx, who.id) : null
    if (!a) return { enabled: true, address: null, sats: 0, pendingSats: 0 }
    const b = await btcBalance(ctx, a).catch(() => null)
    return { enabled: true, address: a, sats: b?.sats ?? 0, pendingSats: b?.pendingSats ?? 0, balanceKnown: !!b }
  }

  /**
   * Registers the address the app derived from the passkey. Set once: the same address again is fine, a different one
   * is refused, so a stolen sign-in cannot redirect purchases.
   */
  async registerBtc(address: string, body: Reader) {
    const ctx = this.ctx
    const why = btcOff(ctx)
    if (why) throw unavailable(why, 'btc_off')
    await rateLimit(ctx.redis, `btc:reg:${address}`, 10, 3600)
    const i = body(z.object({ address: z.string().max(100) }))
    if (!validBtcAddress(i.address)) throw new ApiError(400, 'bad_address', 'That is not a Bitcoin SegWit address (bc1q…).')
    const who = await identityOf(ctx, address)
    if (!who) throw notFound('No account for this wallet.')
    const { rows } = await ctx.db.query<{ address: string }>(
      'insert into btc_wallets (identity_id, address) values ($1, $2) on conflict (identity_id) do update set address = btc_wallets.address returning address',
      [who.id, i.address],
    )
    if (rows[0].address !== i.address) throw new ApiError(409, 'btc_address_set', 'This account already has a Bitcoin address, and it cannot be changed.')
    return this.btc(address)
  }

  /** What the phone needs to build a send: this wallet's outputs and the current fee rates. Only the registered address. */
  async btcSendInfo(address: string) {
    const ctx = this.ctx
    const why = btcOff(ctx)
    if (why) throw unavailable(why, 'btc_off')
    await rateLimit(ctx.redis, `btc:info:${address}`, 60, 3600)
    const who = await identityOf(ctx, address)
    const a = who ? await btcAddressOf(ctx, who.id) : null
    if (!a) throw new ApiError(404, 'no_btc_wallet', 'Make your Bitcoin wallet first.')
    const [utxos, fees] = await Promise.all([btcUtxos(ctx, a), btcFees(ctx)]).catch(() => {
      throw unavailable('Bitcoin network data is not available right now. Try again in a moment.', 'btc_data')
    })
    return { address: a, utxos, fees, klyroFee: btcSendFee(ctx) }
  }

  /** Passes a signed transaction to the network. Its first input must spend from this account's own address. */
  async btcBroadcast(address: string, body: Reader) {
    const ctx = this.ctx
    const why = btcOff(ctx)
    if (why) throw unavailable(why, 'btc_off')
    await rateLimit(ctx.redis, `btc:send:${address}`, 20, 3600)
    const i = body(z.object({ hex: z.string().regex(/^[0-9a-fA-F]{120,40000}$/), order: z.string().max(40).optional() }))
    const who = await identityOf(ctx, address)
    const mine = who ? await btcAddressOf(ctx, who.id) : null
    if (!mine) throw new ApiError(404, 'no_btc_wallet', 'Make your Bitcoin wallet first.')
    const ok = await btcSpendsFrom(ctx, i.hex, mine).catch(() => {
      throw unavailable('Bitcoin network data is not available right now. Try again in a moment.', 'btc_data')
    })
    if (!ok) throw new ApiError(400, 'btc_not_yours', 'That transaction does not spend from your Bitcoin address.')
    try {
      const txid = await btcBroadcast(ctx, i.hex)
      // It pays a swap: tell the bridge now. Not waited for.
      if (i.order) void btcDepositSent(ctx, address, i.order, txid)
      return { txid }
    } catch (e) {
      throw new ApiError(422, 'btc_rejected', `The network did not accept the transaction: ${(e as Error).message}`)
    }
  }
}
