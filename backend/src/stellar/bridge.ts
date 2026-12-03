/**
 * Bridging XLM and USDC out of a Klyro account on Stellar, through NEAR Intents 1Click.
 *
 *   1. POST /accounts/:address/bridge: a 1Click quote. 1Click answers with a deposit address and
 *      a numeric memo. Soroban transactions cannot carry a memo, so the account pays the muxed
 *      M address (deposit address + memo as its ID); 1Click reads the ID from the transfer.
 *   2. The user sends that transfer like any other: review, passkey, Klyro's rules and limits.
 *   3. POST /accounts/:address/bridge/:id/deposit tells 1Click the transaction hash.
 *   4. The worker follows the order. 1Click refunds a failed bridge to STELLAR_BRIDGE_REFUND_TO
 *      (a contract account can't be a refund address there), and Klyro pays the user back.
 *
 * 1Click runs on mainnet only, so this is off on testnet. The browser never talks to 1Click.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound, unavailable } from '../lib/errors'
import { body } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { randomToken } from '../lib/encoding'
import { paymasterTransfer } from './core'
import { amount as amountField, fromUnits, muxed, toUnits } from './actions'
import { stellarNet, tokens, type StellarDeployment } from './net'

/** Chains people can bridge to, and how a recipient address looks on each. */
const CHAINS: Record<string, { name: string; address: RegExp }> = {
  eth: { name: 'Ethereum', address: /^0x[0-9a-fA-F]{40}$/ },
  base: { name: 'Base', address: /^0x[0-9a-fA-F]{40}$/ },
  arb: { name: 'Arbitrum', address: /^0x[0-9a-fA-F]{40}$/ },
  sol: { name: 'Solana', address: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ },
  sui: { name: 'Sui', address: /^0x[0-9a-fA-F]{64}$/ },
  starknet: { name: 'Starknet', address: /^0x[0-9a-fA-F]{1,64}$/ },
}
/** Klyro's fee on a bridge of `amount` (decimal string), as a decimal string; null when it rounds to nothing. */
export function bridgeFee(ctx: Ctx, amount: string): string | null {
  const units = (toUnits(amount) * BigInt(ctx.cfg.STELLAR_BRIDGE_FEE_BPS)) / 10_000n
  return units > 0n ? fromUnits(units) : null
}

const SYMBOLS = new Set(['USDC', 'USDT', 'ETH', 'SOL', 'SUI', 'STRK'])

interface OcToken {
  assetId: string
  blockchain: string
  symbol: string
  decimals: number
  price?: number
}
export interface Destination {
  assetId: string
  chain: string
  chainName: string
  symbol: string
  decimals: number
}

type Status = 'awaiting_deposit' | 'deposited' | 'processing' | 'success' | 'incomplete' | 'refunding' | 'refunded' | 'failed' | 'expired'
/** 1Click execution status → order status. */
const STATUS: Record<string, Status> = {
  PENDING_DEPOSIT: 'awaiting_deposit',
  KNOWN_DEPOSIT_TX: 'deposited',
  PROCESSING: 'processing',
  SUCCESS: 'success',
  INCOMPLETE_DEPOSIT: 'incomplete',
  REFUNDED: 'refunding',
  FAILED: 'failed',
}
const FINAL = new Set<Status>(['success', 'refunded', 'failed', 'expired'])

/** Null when bridging is available, else why not. */
export function bridgeOff(ctx: Ctx): string | null {
  const n = stellarNet(ctx)
  if (!n) return 'Stellar is not enabled on this deployment.'
  if (!ctx.cfg.STELLAR_BRIDGE_ENABLED) return 'Bridging is not enabled on this deployment.'
  // The real 1Click has no testnet. Another ONECLICK_URL (a test double) may serve testnet.
  if (n.name !== 'mainnet' && ctx.cfg.ONECLICK_URL.replace(/\/$/, '') === 'https://1click.chaindefuser.com') return 'Bridging runs on Stellar mainnet only: 1Click has no testnet.'
  return null
}

export const refundTo = (ctx: Ctx, n: StellarDeployment) => ctx.cfg.STELLAR_BRIDGE_REFUND_TO ?? n.paymaster.publicKey()

async function oc<T>(ctx: Ctx, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (ctx.cfg.ONECLICK_JWT) headers.authorization = `Bearer ${ctx.cfg.ONECLICK_JWT}`
  let r: Response
  try {
    r = await ctx.fetch(`${ctx.cfg.ONECLICK_URL.replace(/\/$/, '')}${path}`, {
      method: init?.method ?? 'GET',
      headers,
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw unavailable('The bridge is not answering. Try again shortly.', 'bridge_unavailable')
  }
  const j = (await r.json().catch(() => null)) as (T & { message?: string }) | null
  if (!r.ok || !j) {
    const msg = typeof j?.message === 'string' ? j.message.split('\n')[0].slice(0, 200) : `HTTP ${r.status}`
    throw new ApiError(r.status >= 500 || !j ? 503 : 422, 'bridge_refused', `The bridge refused this: ${msg}`)
  }
  return j
}

let tokenCache: { at: number; list: OcToken[] } | null = null
async function ocTokens(ctx: Ctx) {
  if (tokenCache && Date.now() - tokenCache.at < 10 * 60_000) return tokenCache.list
  const list = await oc<OcToken[]>(ctx, '/v0/tokens')
  tokenCache = { at: Date.now(), list }
  return list
}

/** 1Click's IDs for Stellar XLM and USDC, and every destination Klyro offers. */
export async function catalog(ctx: Ctx) {
  const list = await ocTokens(ctx)
  const origin: Record<'XLM' | 'USDC', string | null> = { XLM: null, USDC: null }
  for (const t of list) if (t.blockchain === 'stellar' && (t.symbol === 'XLM' || t.symbol === 'USDC')) origin[t.symbol] = t.assetId
  const destinations: Destination[] = list
    .filter((t) => t.blockchain in CHAINS && SYMBOLS.has(t.symbol))
    .map((t) => ({ assetId: t.assetId, chain: t.blockchain, chainName: CHAINS[t.blockchain].name, symbol: t.symbol, decimals: t.decimals }))
    .sort((a, b) => a.chainName.localeCompare(b.chainName) || a.symbol.localeCompare(b.symbol))
  return { origin, destinations }
}

const fmt = (units: string, decimals: number) => {
  const s = units.padStart(decimals + 1, '0')
  const w = s.slice(0, s.length - decimals)
  const f = s.slice(s.length - decimals).replace(/0+$/, '')
  return f ? `${w}.${f}` : w
}

export function publicOrder(o: Record<string, any>) {
  return {
    id: o.id,
    asset: o.asset,
    amount: o.amount_in,
    to: { chain: o.dest_chain, chainName: CHAINS[o.dest_chain]?.name ?? o.dest_chain, symbol: o.dest_symbol, recipient: o.recipient },
    expectedOut: fmt(o.amount_out, o.dest_decimals),
    minOut: fmt(o.min_amount_out, o.dest_decimals),
    // Paid to Klyro, which forwards it to the bridge: the bridge's deposit address is never shown.
    klyroFee: o.fee ?? null,
    status: o.status as Status,
    depositTx: o.deposit_tx,
    destTx: o.dest_tx,
    refund: o.refund_amount ? { amount: fromUnits(BigInt(o.refund_amount)), tx: o.refund_tx } : null,
    error: o.error,
    deadline: o.deadline,
    createdAt: o.created_at,
  }
}

interface OcStatus {
  status: string
  swapDetails?: { destinationChainTxHashes?: { hash: string }[]; refundedAmount?: string; refundReason?: string }
}

/** Reads 1Click's view of an order and moves it on; pays back a refunded bridge. Returns the row. */
export async function refresh(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  if (FINAL.has(o.status)) return o
  if (o.status === 'awaiting_deposit' && new Date(o.deadline) < new Date()) {
    const { rows } = await ctx.db.query(`update bridge_orders set status = 'expired', updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [o.id])
    return rows[0] ?? o
  }
  if (o.status !== 'refunding') {
    const s = await oc<OcStatus>(ctx, `/v0/status?depositAddress=${encodeURIComponent(o.deposit_address)}&depositMemo=${encodeURIComponent(o.deposit_memo)}`)
    // 1Click can still say "pending deposit" just after Klyro paid it: never move an order back.
    const next = STATUS[s.status] === 'awaiting_deposit' && o.status !== 'awaiting_deposit' ? o.status : (STATUS[s.status] ?? o.status)
    const destTx = s.swapDetails?.destinationChainTxHashes?.[0]?.hash ?? null
    const refund = next === 'refunding' ? (s.swapDetails?.refundedAmount ?? null) : null
    if (next === o.status && !destTx) return o
    const { rows } = await ctx.db.query(
      `update bridge_orders set status = $2, dest_tx = coalesce($3, dest_tx), refund_amount = coalesce($4, refund_amount), error = coalesce($5, error), updated_at = now()
       where id = $1 and status not in ('success', 'refunded', 'failed', 'expired', 'refunding') returning *`,
      [o.id, next, destTx, refund, s.status === 'FAILED' || s.status === 'REFUNDED' ? (s.swapDetails?.refundReason ?? null) : null],
    )
    o = rows[0] ?? o
  }
  if (o.status === 'refunding') return payBack(ctx, o)
  return o
}

/** 1Click returned the funds to Klyro's refund account; send them on to the user, once. */
async function payBack(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)
  if (!n || !o.refund_amount || BigInt(o.refund_amount) <= 0n) return o
  // Claim the refund first so two workers can never pay it twice.
  const { rows } = await ctx.db.query(`update bridge_orders set refund_tx = 'sending', updated_at = now() where id = $1 and status = 'refunding' and refund_tx is null returning *`, [o.id])
  if (!rows[0]) return o
  const sac = tokens(n)[o.asset as 'XLM' | 'USDC'].contract
  try {
    // Klyro's fee goes back with the bridge's refund.
    const back = BigInt(o.refund_amount) + (o.fee ? toUnits(o.fee) : 0n)
    const sent = await paymasterTransfer(n, sac, o.address, back)
    const done = await ctx.db.query(`update bridge_orders set status = 'refunded', refund_amount = $3, refund_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash, back.toString()])
    return done.rows[0]
  } catch (e) {
    // Leave it claimed: a payment that may have gone through must be checked by a person, not retried.
    const done = await ctx.db.query(`update bridge_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, `refund to the user failed: ${(e as Error).message.slice(0, 200)}`])
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'bridge refund failed')
    return done.rows[0]
  }
}

/**
 * Pays the bridge once the user has paid Klyro (a bridge's payment request): the order's amount from
 * the paymaster to the bridge's deposit address. Klyro's fee stays. If it fails, the user gets
 * everything back. Returns null when the request is not a bridge.
 */
export async function fundBridge(ctx: Ctx, requestId: string, payer: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  const { rows } = await ctx.db.query(`update bridge_orders set deposit_tx = 'sending', updated_at = now() where request_id = $1 and status = 'awaiting_deposit' and deposit_tx is null returning *`, [requestId])
  const o = rows[0]
  if (!o) return null
  const sac = tokens(n)[o.asset as 'XLM' | 'USDC'].contract
  try {
    const sent = await paymasterTransfer(n, sac, o.pay_to, toUnits(o.amount_in))
    await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash: sent.hash, depositAddress: o.deposit_address, memo: o.deposit_memo } }).catch((e) =>
      ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bridge deposit notice failed; 1Click also watches the chain'),
    )
    const up = await ctx.db.query(`update bridge_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    return { status: 'deposited' as const, order: up.rows[0] }
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'paying the bridge failed; paying the user back')
    const total = toUnits(o.amount_in) + (o.fee ? toUnits(o.fee) : 0n)
    const back = await paymasterTransfer(n, sac, payer, total).catch(() => null)
    const up = await ctx.db.query(
      `update bridge_orders set status = $2, deposit_tx = null, refund_amount = $3, refund_tx = $4, error = $5, updated_at = now() where id = $1 returning *`,
      [o.id, back ? 'refunded' : 'failed', total.toString(), back?.hash ?? null, back ? 'Could not reach the bridge; refunded.' : `paying the bridge failed and the refund failed too: ${(e as Error).message.slice(0, 150)}`],
    )
    return { status: 'failed' as const, order: up.rows[0] }
  }
}

/** Follows open orders (worker). */
export async function bridgeTick(ctx: Ctx) {
  if (bridgeOff(ctx)) return
  const { rows } = await ctx.db.query(
    `select * from bridge_orders where status in ('deposited', 'processing', 'incomplete') or (status = 'refunding' and refund_tx is null) or (status = 'awaiting_deposit' and deadline < now()) order by updated_at limit 20`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bridge refresh failed'))
}

export function bridgeRoutes(ctx: Ctx, requireStellar: MiddlewareHandler, record: (address: string, title: string, detail: unknown) => Promise<void>) {
  const r = new Router<{ Variables: { stellarAddress: string; ipHash: string } }>()
  const on = () => {
    const why = bridgeOff(ctx)
    if (why) throw unavailable(why, 'bridge_off')
    return stellarNet(ctx)!
  }

  r.get('/bridge/options', async (c) => {
    const why = bridgeOff(ctx)
    if (why) return c.json({ available: false, reason: why, destinations: [] })
    const { destinations } = await catalog(ctx)
    return c.json({ available: true, from: ['USDC', 'XLM'], destinations })
  })

  r.post('/accounts/:address/bridge', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const n = on()
    await rateLimit(ctx.redis, `bridge:q:${address}`, 30, 3600)
    const i = await body(c, z.object({ asset: z.enum(['USDC', 'XLM']), amount: amountField, destAsset: z.string().max(200), recipient: z.string().trim().max(100) }))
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
    const fee = bridgeFee(ctx, i.amount)
    const total = fromUnits(toUnits(i.amount) + (fee ? toUnits(fee) : 0n))
    const requestId = randomToken(9)
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,$4,$5,$6,$7)`, [requestId, n.name, n.paymaster.publicKey(), i.asset, total, `Klyro bridge ${id}`, rows[0].deadline])
    const up = await ctx.db.query('update bridge_orders set fee = $2, request_id = $3 where id = $1 returning *', [id, fee, requestId])
    const order = publicOrder(up.rows[0])
    return c.json({ order, timeEstimateSecs: q.quote.timeEstimate ?? null, klyroFee: fee ? { asset: i.asset, amount: fee, bps: ctx.cfg.STELLAR_BRIDGE_FEE_BPS } : null, requestId, action: { type: 'transfer', asset: i.asset, to: n.paymaster.publicKey(), amount: total, memo: `Bridge ${id}` } }, 201)
  })

  r.post('/accounts/:address/bridge/:id/deposit', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    on()
    const i = await body(c, z.object({ txHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    const { rows } = await ctx.db.query('select * from bridge_orders where id = $1 and address = $2', [c.req.param('id'), address])
    const o = rows[0]
    if (!o) throw notFound()
    // Paid to Klyro: Klyro recorded the deposit itself when it paid the bridge.
    if (o.status !== 'awaiting_deposit' || o.request_id) return c.json({ order: publicOrder(o) })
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
    await record(address, `Bridge started: ${o.amount_in} ${o.asset} to ${CHAINS[o.dest_chain]?.name ?? o.dest_chain}`, { orderId: o.id, recipient: o.recipient, tx: i.txHash })
    return c.json({ order: publicOrder(order) })
  })

  r.get('/accounts/:address/bridge', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from bridge_orders where address = $1 order by created_at desc limit 50', [c.get('stellarAddress')])
    return c.json({ items: rows.map(publicOrder) })
  })

  r.get('/accounts/:address/bridge/:id', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from bridge_orders where id = $1 and address = $2', [c.req.param('id'), c.get('stellarAddress')])
    if (!rows[0]) throw notFound()
    const o = bridgeOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return c.json({ order: publicOrder(o) })
  })

  return r
}
