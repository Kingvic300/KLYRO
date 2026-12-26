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
import { suiNet } from '../gateway/sui'
import { walletPlan } from './sui/home'
import { starknetNet } from './starknet/net'
import { walletAccount } from './starknet/wallet'
import { evmNet, walletAddressOf } from '../gateway/evm-wallet'
import { identityOf } from './identity.service'

/** Wallet accounts besides Stellar that can pay the bridge themselves, and what they pay in. */
const ORIGIN_ASSETS = { sui: ['SUI', 'USDC'], starknet: ['USDC', 'STRK', 'ETH'], base: ['USDC'], monad: ['USDC'] } as const
type OtherOrigin = keyof typeof ORIGIN_ASSETS
const ORIGIN_NAME: Record<OtherOrigin, string> = { sui: 'Sui', starknet: 'Starknet', base: 'Base', monad: 'Monad' }

const toBase = (amount: string, decimals: number) => {
  const [w, f = ''] = amount.split('.')
  if (f.length > decimals) throw bad(`At most ${decimals} decimal places.`)
  return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}

/** Why the wallet's `from` account cannot bridge on this deployment, or null. 1Click is mainnet only. */
function originOff(ctx: Ctx, from: OtherOrigin): string | null {
  if (from === 'sui') {
    const n = suiNet(ctx)
    return !n ? 'Sui is not on.' : n.name !== 'mainnet' ? 'Sending from Sui to other chains runs on mainnet only.' : null
  }
  if (from === 'base' || from === 'monad') {
    if (ctx.cfg.STELLAR_NETWORK !== 'mainnet') return `Sending from ${ORIGIN_NAME[from]} to other chains runs on mainnet only.`
    return !ctx.cfg.EVM_WALLETS_ENABLED || !evmNet(ctx, from) ? `${ORIGIN_NAME[from]} is not on.` : null
  }
  const n = starknetNet(ctx)
  return !n ? 'Starknet is not on.' : n.name !== 'mainnet' ? 'Sending from Starknet to other chains runs on mainnet only.' : null
}

/** The wallet's own account on `from`, looked up here, never taken from the request. */
async function originAddress(ctx: Ctx, from: OtherOrigin, wallet: string): Promise<string> {
  if (from === 'sui') {
    const p = await walletPlan(ctx, wallet)
    if (!p) throw bad('Your Sui account is not set up yet.')
    return p.address
  }
  if (from === 'base' || from === 'monad') {
    // One smart-wallet address on every EVM network, derived from the account's first passkey.
    const who = await identityOf(ctx, wallet)
    if (!who) throw bad('Your account was not found.')
    return walletAddressOf(new Uint8Array(who.publicKey))
  }
  return (await walletAccount(ctx, starknetNet(ctx)!, wallet)).address
}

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
    const { destinations, all } = await catalog(ctx)
    // Each wallet account that can pay the bridge, with the tokens 1Click takes from it.
    const origins = [{ chain: 'stellar', assets: ['USDC', 'XLM'] as string[] }]
    // Base and Monad are paid from the EVM send screen, not the Stellar cross-chain screen, so they are listed apart.
    const evmOrigins: { chain: string; assets: string[] }[] = []
    for (const chain of Object.keys(ORIGIN_ASSETS) as OtherOrigin[]) {
      if (originOff(ctx, chain)) continue
      const assets = ORIGIN_ASSETS[chain].filter((a) => all.some((t) => t.blockchain === chain && t.symbol === a))
      if (!assets.length) continue
      if (chain === 'base' || chain === 'monad') evmOrigins.push({ chain, assets })
      else origins.push({ chain, assets })
    }
    return { available: true, from: ['USDC', 'XLM'], origins, evmOrigins, destinations }
  }

  async postAccountsByAddressBridge(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { on } = helpers(ctx)
    const address = wallet
    const n = on()
    const raw = body(
      z.object({
        /** A price only: nothing is created, so a screen can show it as the amount changes. */
        dry: z.boolean().default(false),
        from: z.enum(['stellar', 'sui', 'starknet', 'base', 'monad']).default('stellar'),
        asset: z.enum(['USDC', 'XLM', 'SUI', 'STRK', 'ETH']),
        amount: z.string().regex(/^\d{1,12}(\.\d{1,18})?$/),
        destAsset: z.string().max(200),
        recipient: z.string().max(200).transform(cleanAddress),
      }),
    )
    if (raw.dry) {
      await rateLimit(ctx.redis, `bridge:p:${address}`, 240, 3600)
      return this.previewQuote(wallet, raw.from, raw)
    }
    await rateLimit(ctx.redis, `bridge:q:${address}`, 30, 3600)
    if (raw.from !== 'stellar') return this.quoteFromWallet(wallet, raw.from, raw)
    const i = { ...raw, asset: z.enum(['USDC', 'XLM']).parse(raw.asset), amount: amountField.parse(raw.amount) }
    const { origin, destinations } = await catalog(ctx)
    const dest = destinations.find((d) => d.assetId === i.destAsset)
    if (!dest) throw bad('Klyro does not bridge to that token.')
    if (!CHAINS[dest.chain].address.test(i.recipient)) throw bad(`That is not a ${CHAINS[dest.chain].name} address.`)
    const originAsset = origin[i.asset]
    if (!originAsset) throw unavailable(`The bridge does not offer ${i.asset} on Stellar right now.`, 'bridge_unavailable')
    const q = await oc<{ quote: { amountOut: string; minAmountOut: string; depositAddress?: string; depositMemo?: string; deadline?: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
      unit: { decimals: 7, symbol: i.asset },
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

  /** What the bridge would pay out for this, with no order and no payment request: only a price. */
  private async previewQuote(wallet: string, from: 'stellar' | OtherOrigin, i: { asset: string; amount: string; destAsset: string; recipient: string }) {
    const ctx = this.ctx
    const { on } = helpers(ctx)
    const n = on()
    const { origin, destinations, all } = await catalog(ctx)
    const dest = destinations.find((d) => d.assetId === i.destAsset)
    if (!dest) throw bad('Klyro does not bridge to that token.')
    if (!CHAINS[dest.chain].address.test(i.recipient)) throw bad(`That is not a ${CHAINS[dest.chain].name} address.`)
    let originAsset: string | undefined
    let units: bigint
    let refund: string
    let depositMode: 'MEMO' | 'SIMPLE'
    if (from === 'stellar') {
      originAsset = origin[i.asset as 'USDC' | 'XLM'] ?? undefined
      units = toUnits(amountField.parse(i.amount))
      refund = refundTo(ctx, n)
      depositMode = 'MEMO'
    } else {
      const off = originOff(ctx, from)
      if (off) throw unavailable(off, 'bridge_unavailable')
      const src = all.find((t) => t.blockchain === from && t.symbol === i.asset)
      originAsset = src?.assetId
      units = src ? toBase(i.amount, src.decimals) : 0n
      refund = await originAddress(ctx, from, wallet)
      depositMode = 'SIMPLE'
    }
    if (!originAsset) throw unavailable(`The bridge does not take ${i.asset} on ${from === 'stellar' ? 'Stellar' : ORIGIN_NAME[from]} right now.`, 'bridge_unavailable')
    if (units <= 0n) throw bad('Enter an amount.')
    const q = await oc<{ quote: { amountOut: string; minAmountOut: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
      unit: from === 'stellar' ? { decimals: 7, symbol: i.asset } : { decimals: all.find((t) => t.blockchain === from && t.symbol === i.asset)?.decimals ?? 6, symbol: i.asset },
      method: 'POST',
      body: {
        dry: true,
        depositMode,
        swapType: 'EXACT_INPUT',
        slippageTolerance: 100,
        originAsset,
        depositType: 'ORIGIN_CHAIN',
        destinationAsset: dest.assetId,
        amount: units.toString(),
        refundTo: refund,
        refundType: 'ORIGIN_CHAIN',
        recipient: i.recipient,
        recipientType: 'DESTINATION_CHAIN',
        deadline: new Date(Date.now() + 3600_000).toISOString(),
        referral: 'klyro',
      },
    })
    const fmt = (v: string) => {
      const u = BigInt(v)
      const f = (u % 10n ** BigInt(dest.decimals)).toString().padStart(dest.decimals, '0').replace(/0+$/, '')
      return `${u / 10n ** BigInt(dest.decimals)}${f ? '.' + f : ''}`
    }
    return { preview: { amountOut: fmt(q.quote.amountOut), minOut: fmt(q.quote.minAmountOut), symbol: dest.symbol, timeEstimateSecs: q.quote.timeEstimate ?? null } }
  }

  /**
   * A bridge paid straight from the wallet's Sui or Starknet account: 1Click gives a deposit address
   * there, the wallet pays it (the client signs that transfer with the passkey), and a refund goes back
   * to the same account. Klyro takes no fee on these yet: nothing passes through it.
   */
  private async quoteFromWallet(wallet: string, from: OtherOrigin, i: { asset: string; amount: string; destAsset: string; recipient: string }) {
    const ctx = this.ctx
    const n = stellarNet(ctx)!
    const off = originOff(ctx, from)
    if (off) throw unavailable(off, 'bridge_unavailable')
    if (!(ORIGIN_ASSETS[from] as readonly string[]).includes(i.asset)) throw bad(`Klyro sends ${ORIGIN_ASSETS[from].join(', ')} from ${ORIGIN_NAME[from]}.`)
    const { destinations, all } = await catalog(ctx)
    const dest = destinations.find((d) => d.assetId === i.destAsset)
    if (!dest) throw bad('Klyro does not bridge to that token.')
    if (!CHAINS[dest.chain].address.test(i.recipient)) throw bad(`That is not a ${CHAINS[dest.chain].name} address.`)
    if (dest.chain === from) throw bad('That is on the same chain: send it directly.')
    const src = all.find((t) => t.blockchain === from && t.symbol === i.asset)
    if (!src) throw unavailable(`The bridge does not take ${i.asset} on ${ORIGIN_NAME[from]} right now.`, 'bridge_unavailable')
    const units = toBase(i.amount, src.decimals)
    if (units <= 0n) throw bad('Enter an amount.')
    const refund = await originAddress(ctx, from, wallet)
    const q = await oc<{ quote: { amountOut: string; minAmountOut: string; depositAddress?: string; deadline?: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
      unit: { decimals: src.decimals, symbol: i.asset },
      method: 'POST',
      body: {
        dry: false,
        depositMode: 'SIMPLE',
        swapType: 'EXACT_INPUT',
        slippageTolerance: 100,
        originAsset: src.assetId,
        depositType: 'ORIGIN_CHAIN',
        destinationAsset: dest.assetId,
        amount: units.toString(),
        refundTo: refund,
        refundType: 'ORIGIN_CHAIN',
        recipient: i.recipient,
        recipientType: 'DESTINATION_CHAIN',
        deadline: new Date(Date.now() + 3600_000).toISOString(),
        referral: 'klyro',
      },
    })
    const depositAddress = q.quote.depositAddress
    if (!depositAddress || !/^0x[0-9a-fA-F]{1,64}$/.test(depositAddress)) throw unavailable('The bridge gave a deposit address Klyro cannot pay.', 'bridge_unavailable')
    const id = `brg_${randomToken(8)}`
    const { rows } = await ctx.db.query(
      `insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline, origin_chain, origin_address, origin_decimals)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'',$10,$11,$12,$13,$14,$15,$16,$17) returning *`,
      [id, wallet, n.name, i.asset, i.amount, dest.assetId, dest.chain, dest.symbol, i.recipient, depositAddress, q.quote.amountOut, q.quote.minAmountOut, dest.decimals, q.quote.deadline ?? new Date(Date.now() + 3600_000).toISOString(), from, refund, src.decimals],
    )
    // The wallet pays this from its own account on `from`; the client checks `to` and `amount` before signing.
    return { order: publicOrder(rows[0]), timeEstimateSecs: q.quote.timeEstimate ?? null, klyroFee: null, pay: { chain: from, from: refund, to: depositAddress, asset: i.asset, amount: i.amount } }
  }

  async postAccountsByAddressBridgeByIdDeposit(id: string, wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    const i = body(z.object({ txHash: z.string().regex(/^([0-9a-f]{64}|0x[0-9a-fA-F]{1,64}|[1-9A-HJ-NP-Za-km-z]{43,44})$/) }))
    const { rows } = await ctx.db.query('select * from bridge_orders where id = $1 and address = $2', [id, address])
    const o = rows[0]
    if (!o) throw notFound()
    if (o.origin_chain && o.origin_chain !== 'stellar') return this.depositFromWallet(o, i.txHash)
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

  /**
   * The wallet paid the deposit address from its Sui or Starknet account. 1Click watches that chain
   * and its status is what moves the order on; this only tells it sooner and lists the send.
   */
  private async depositFromWallet(o: Record<string, any>, txHash: string) {
    const ctx = this.ctx
    const { record } = helpers(ctx)
    const ok = o.origin_chain === 'sui' ? /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(txHash) : /^0x[0-9a-fA-F]{1,64}$/.test(txHash)
    if (!ok) throw bad('That is not a transaction on the chain this was paid from.', 'not_deposit')
    if (o.status !== 'awaiting_deposit') return { order: publicOrder(o) }
    await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash, depositAddress: o.deposit_address } }).catch((e) =>
      ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bridge deposit notice failed; 1Click also watches the chain'),
    )
    const up = await ctx.db.query(`update bridge_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [o.id, txHash])
    const chainName = CHAINS[o.dest_chain]?.name ?? o.dest_chain
    await record(o.address, `Sent ${o.amount_in} ${o.asset} to ${o.recipient.slice(0, 6)}…${o.recipient.slice(-4)} on ${chainName}`, { orderId: o.id, recipient: o.recipient, chain: o.dest_chain, chainName, symbol: o.dest_symbol, tx: txHash, from: o.origin_chain })
    return { order: publicOrder(up.rows[0] ?? o) }
  }

  async getAccountsByAddressBridge(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query(`select * from bridge_orders where address = $1 and not exists (select 1 from onramp_orders o where o.bridge_id = bridge_orders.id and o.app_id is not null) order by created_at desc limit 50`, [wallet])
    return { items: rows.map(publicOrder) }
  }

  async getAccountsByAddressBridgeById(id: string, wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from bridge_orders where id = $1 and address = $2', [id, wallet])
    if (!rows[0]) throw notFound()
    const o = bridgeOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return { order: publicOrder(o) }
  }

  /** What can be received from other chains (BTC, USDT, USDC, MON), as USDC in the account. */
  async getReceiveOptions() {
    const why = bridgeOff(this.ctx)
    if (why) return { available: false, reason: why, sources: [] }
    return { available: true, sources: await sources(this.ctx), into: 'USDC', feeBps: this.ctx.cfg.STELLAR_BRIDGE_FEE_BPS, flatUsdc: this.ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC }
  }

  async postReceive(wallet: string, body: Reader) {
    await rateLimit(this.ctx.redis, `bridge:in:${wallet}`, 20, 3600)
    const i = body(z.object({ sourceAsset: z.string().max(200), amount: z.string().trim().max(30).optional(), refundTo: z.string().trim().max(120) }))
    return quoteIn(this.ctx, wallet, i)
  }

  async listReceive(wallet: string) {
    // One a payer opened from the payment link is theirs until money is on its way: it carries their refund address.
    const { rows } = await this.ctx.db.query(`select * from bridge_in_orders where address = $1 and not (via_link and status in ('awaiting_deposit', 'expired')) order by created_at desc limit 50`, [wallet])
    return { items: rows.map(publicIn) }
  }

  async getReceive(id: string, wallet: string) {
    const { rows } = await this.ctx.db.query('select * from bridge_in_orders where id = $1 and address = $2', [id, wallet])
    if (!rows[0]) throw notFound()
    const o = bridgeOff(this.ctx) ? rows[0] : await refreshIn(this.ctx, rows[0]).catch(() => rows[0])
    return { order: publicIn(o) }
  }
}
