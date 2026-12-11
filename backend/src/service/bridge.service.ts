import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { bad, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { amount as amountField, fromUnits, muxed, toUnits } from './stellar/actions'
import { stellarNet } from './stellar/net'
import { CHAINS, bridgeFee, cleanAddress, bridgeOff, catalog, flatFeeIn, oc, publicOrder, refresh, refundTo } from './stellar/bridge'
import { event } from './stellar/events'
import { publicIn, quoteIn, refreshIn, sources } from './stellar/bridge-in'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const record = (address: string, title: string, detail: unknown) => event(ctx, { address, kind: 'bridge', title, detail })

  const on = () => {
    const why = bridgeOff(ctx)
    if (why) throw unavailable(why, 'bridge_off')
    return stellarNet(ctx)!
  }
  return { record, on }
}

@Injectable()
export class BridgeService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getBridgeOptions() {
    const ctx = this.ctx
    const why = bridgeOff(ctx)
    if (why) return ({ available: false, reason: why, destinations: [] })
    const { destinations } = await catalog(ctx)
    return { available: true, from: ['USDC', 'XLM'], destinations }
  }

  async postAccountsByAddressBridge(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { on } = helpers(ctx)
    const address = wallet
    const n = on()
    await rateLimit(ctx.redis, `bridge:q:${address}`, 30, 3600)
    const i = body(z.object({ asset: z.enum(['USDC', 'XLM']), amount: amountField, destAsset: z.string().max(200), recipient: z.string().max(200).transform(cleanAddress) }))
    const { origin, destinations } = await catalog(ctx)
    const dest = destinations.find((d) => d.assetId === i.destAsset)
    if (!dest) throw bad('Klyro does not bridge to that token.')
    if (!CHAINS[dest.chain].address.test(i.recipient)) throw bad(`That is not a ${CHAINS[dest.chain].name} address.`)
    const originAsset = origin[i.asset]
    if (!originAsset) throw unavailable(`The bridge does not offer ${i.asset} on Stellar right now.`, 'bridge_unavailable')
    const q = await oc<{ quote: { amountOut: string; minAmountOut: string; depositAddress?: string; depositMemo?: string; deadline?: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
      method: 'POST',
      body: {
        dry: false,
        depositMode: 'MEMO',
        swapType: 'EXACT_INPUT',
        slippageTolerance: 100,
        originAsset,
        depositType: 'ORIGIN_CHAIN',
        destinationAsset: dest.assetId,
        amount: toUnits(i.amount).toString(),
        refundTo: refundTo(ctx, n),
        refundType: 'ORIGIN_CHAIN',
        recipient: i.recipient,
        recipientType: 'DESTINATION_CHAIN',
        deadline: new Date(Date.now() + 3600_000).toISOString(),
        referral: 'klyro',
      },
    })
    const { depositAddress, depositMemo } = q.quote
    if (!depositAddress || !depositMemo || !/^G[A-Z2-7]{55}$/.test(depositAddress)) throw unavailable('The bridge gave a deposit address Klyro cannot pay.', 'bridge_unavailable')
    let payTo: string
    try {
      payTo = muxed(depositAddress, depositMemo)
    } catch {
      throw unavailable('The bridge asked for a text memo, which a Klyro account cannot send.', 'bridge_unavailable')
    }
    const id = `brg_${randomToken(8)}`
    const { rows } = await ctx.db.query(
      `insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,
      [id, address, n.name, i.asset, i.amount, dest.assetId, dest.chain, dest.symbol, i.recipient, depositAddress, depositMemo, payTo, q.quote.amountOut, q.quote.minAmountOut, dest.decimals, q.quote.deadline ?? new Date(Date.now() + 3600_000).toISOString()],
    )
    // The user pays Klyro the amount and the fee, tied to this order; Klyro then pays the bridge.
    const fee = bridgeFee(ctx, i.amount, await flatFeeIn(ctx, i.asset))
    const total = fromUnits(toUnits(i.amount) + (fee ? toUnits(fee) : 0n))
    const requestId = randomToken(9)
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,$4,$5,$6,$7)`, [requestId, n.name, n.paymaster.publicKey(), i.asset, total, `Klyro bridge ${id}`, rows[0].deadline])
    const up = await ctx.db.query('update bridge_orders set fee = $2, request_id = $3 where id = $1 returning *', [id, fee, requestId])
    const order = publicOrder(up.rows[0])
    return { order, timeEstimateSecs: q.quote.timeEstimate ?? null, klyroFee: fee ? { asset: i.asset, amount: fee, bps: ctx.cfg.STELLAR_BRIDGE_FEE_BPS } : null, requestId, action: { type: 'transfer', asset: i.asset, to: n.paymaster.publicKey(), amount: total, memo: `Bridge ${id}` } }
  }

  async postAccountsByAddressBridgeByIdDeposit(id: string, wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    const i = body(z.object({ txHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    const { rows } = await ctx.db.query('select * from bridge_orders where id = $1 and address = $2', [id, address])
    const o = rows[0]
    if (!o) throw notFound()
    // Paid to Klyro: Klyro recorded the deposit itself when it paid the bridge.
    if (o.status !== 'awaiting_deposit' || o.request_id) return ({ order: publicOrder(o) })
    // Only a confirmed transfer from this account, of this amount, to this order's address counts.
    const paid = await ctx.db.query(
      `select 1 from stellar_events where tx_hash = $1 and address = $2 and status = 'confirmed' and detail->'action'->>'to' = $3 and detail->'action'->>'amount' = $4 and detail->'action'->>'asset' = $5`,
      [i.txHash, address, o.pay_to, o.amount_in, o.asset],
    )
    if (!paid.rowCount) throw bad('That transaction is not this bridge deposit.', 'not_deposit')
    await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash: i.txHash, depositAddress: o.deposit_address, memo: o.deposit_memo } }).catch((e) =>
      ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bridge deposit notice failed; 1Click also watches the chain'),
    )
    const up = await ctx.db.query(`update bridge_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [o.id, i.txHash])
    const order = up.rows[0] ?? o
    await record(address, `Sent ${o.amount_in} ${o.asset} to ${o.recipient.slice(0, 6)}…${o.recipient.slice(-4)} on ${CHAINS[o.dest_chain]?.name ?? o.dest_chain}`, { orderId: o.id, recipient: o.recipient, chain: o.dest_chain, chainName: CHAINS[o.dest_chain]?.name ?? o.dest_chain, symbol: o.dest_symbol, tx: i.txHash })
    return { order: publicOrder(order) }
  }

  async getAccountsByAddressBridge(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from bridge_orders where address = $1 order by created_at desc limit 50', [wallet])
    return { items: rows.map(publicOrder) }
  }

  async getAccountsByAddressBridgeById(id: string, wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from bridge_orders where id = $1 and address = $2', [id, wallet])
    if (!rows[0]) throw notFound()
    const o = bridgeOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return { order: publicOrder(o) }
  }

  /** What can be received from other chains (BTC, USDT, USDC), as USDC in the account. */
  async getReceiveOptions() {
    const why = bridgeOff(this.ctx)
    if (why) return { available: false, reason: why, sources: [] }
    return { available: true, sources: await sources(this.ctx), into: 'USDC', feeBps: this.ctx.cfg.STELLAR_BRIDGE_FEE_BPS, flatUsdc: this.ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC }
  }

  async postReceive(wallet: string, body: Reader) {
    await rateLimit(this.ctx.redis, `bridge:in:${wallet}`, 20, 3600)
    const i = body(z.object({ sourceAsset: z.string().max(200), amount: z.string().trim().max(30), refundTo: z.string().trim().max(120) }))
    return quoteIn(this.ctx, wallet, i)
  }

  async listReceive(wallet: string) {
    const { rows } = await this.ctx.db.query('select * from bridge_in_orders where address = $1 order by created_at desc limit 50', [wallet])
    return { items: rows.map(publicIn) }
  }

  async getReceive(id: string, wallet: string) {
    const { rows } = await this.ctx.db.query('select * from bridge_in_orders where id = $1 and address = $2', [id, wallet])
    if (!rows[0]) throw notFound()
    const o = bridgeOff(this.ctx) ? rows[0] : await refreshIn(this.ctx, rows[0]).catch(() => rows[0])
    return { order: publicIn(o) }
  }
}
