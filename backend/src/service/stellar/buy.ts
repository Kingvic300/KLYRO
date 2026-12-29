/**
 * Buying any token with naira: ₦ → Linq → USDC on Stellar → NEAR Intents → the buyer's Klyro account
 * on the chain they chose.
 *
 *   1. Options: tokens NEAR Intents lists right now, on chains where the buyer has a Klyro account
 *      that Klyro can send from and whose arrival Klyro can check itself (VERIFY): Sui, and Ethereum,
 *      Base and Monad (the native coin and USDC, the two things Klyro's EVM wallet can send), and Bitcoin
 *      (BTC to the address the buyer's app derived from their passkey), and Solana (SOL and USDC, the same way). The
 *      recipient is always that account: the buyer never types an address (except on Injective, where wallets there are off).
 *   2. Quote: a dry 1Click quote for what the naira buys at Linq's live rate, less Klyro's fees.
 *   3. Order: a normal naira order (onramp.ts) with the destination recorded. Linq delivers USDC to
 *      the paymaster; nothing moves on until Linq says completed and that payment is found on-chain.
 *   4. Then (bridgeOut, called by onramp.ts instead of forwarding): a live 1Click quote, so the price
 *      is never one that expired while the naira was on its way; the paymaster pays the bridge. If no
 *      route answers, the USDC goes to the buyer's Stellar account instead. A bridge that fails is
 *      refunded by bridge.ts to the same Stellar account.
 *   5. Completed only once the destination chain shows the token reaching the recipient (verifyTick).
 *
 * Injective (USDC and INJ) goes by Circle instead, to an address the buyer gives: buy-injective.ts.
 *
 * USDC on Sui skips the bridge: Linq pays it on Sui (../sui/buy-direct.ts). Linq settles on Stellar and Sui only; its
 * other chain flags are refused (unsupported_chain).
 */
import { track } from './payouts'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils'
import { adapters } from '../../chains/adapters'
import { suiNet } from '../../gateway/sui'
import { identityOf } from '../identity.service'
import { suiHome } from '../sui/home'
import { btcArrived, btcOff } from '../../gateway/btc'
import { SOL_USDC, solArrived, solOff } from '../../gateway/solana-wallet'
import { solAddressOf } from '../sol-wallet.service'
import { evmNet, evmNets, publicClient, walletAddressOf } from '../../gateway/evm-wallet'
import type { Address, Hex } from 'viem'
import { Address as StellarAddress, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { paymasterInvoke, paymasterTransfer, read } from './core'
import { fromUnits, muxed, toUnits } from './actions'
import { stellarNet, tokens, type StellarDeployment } from './net'
import { CHAINS, bridgeOff, catalog, oc, refundTo } from './bridge'
import { onrampRate } from './onramp'
import { suiDirect } from '../sui/buy-direct'
import { swapFeeOn } from './wallet'
import { publicTransfer } from '../cctp/transfers'
import { deliverInjective, injectiveBuys, injectiveQuote, onInjective } from './buy-injective'
import { injectiveAddress } from '../injective-address'

/** NEAR Intents chain → the Klyro EVM wallet network, for the chains Klyro's EVM wallet runs on. */
const EVM_NET: Record<string, string> = { eth: 'ethereum', base: 'base', monad: 'monad' }
/** NEAR Intents chain → Klyro chain, for chains where Klyro checks arrival itself. */
const KLYRO_CHAIN: Record<string, string> = { sui: 'sui', btc: 'btc', sol: 'sol', ...EVM_NET }

/** The synthetic destination for XLM on Stellar, delivered by a Soroswap swap and not by the bridge. */
export const XLM_ASSET = 'klyro:stellar:xlm'
/** Slippage allowed on that swap, in basis points. */
const XLM_SLIPPAGE_BPS = 100

export interface BuyDestination {
  assetId: string
  chain: string
  chainName: string
  symbol: string
  decimals: number
  token: string | null
  recipient: string
  priceUsd: number | null
  /** The buyer types the address: Klyro has no account of theirs there. */
  typed?: boolean
  /** Capped by BUY_NEW_ROUTE_MAX_NGN in the app only: Connect apps already settled on Solana, without a cap. */
  newRoute?: boolean
}

/** Null when buying other tokens is available, else why not. */
export function buyOff(ctx: Ctx): string | null {
  return bridgeOff(ctx)
}

/** What this buyer can buy, and where it lands: live from NEAR Intents, never a fixed list. */
export async function buyDestinations(ctx: Ctx, address: string): Promise<BuyDestination[]> {
  if (buyOff(ctx)) return []
  const who = await identityOf(ctx, address)
  if (!who) return []
  // A Sui purchase goes to the wallet's shared Sui account: record it as the Sui chain account first.
  const sn = suiNet(ctx)
  if (sn) await suiHome(ctx, sn, address).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'buy: Sui account not refreshed'))
  // Chains this deployment runs on mainnet and can send from.
  const live = new Map(adapters(ctx).filter((a) => a.network === 'mainnet' && a.profile.capabilities.send === 'onchain').map((a) => [a.chain, a]))
  const { rows } = await ctx.db.query<{ chain: string; address: string }>(
    `select chain, address from chain_accounts where identity_id = $1 and network = 'mainnet' and status in ('registered', 'active')`,
    [who.id],
  )
  const mine = new Map(rows.filter((r) => live.has(r.chain)).map((r) => [r.chain, r.address]))
  // EVM: one smart wallet address, the same on Ethereum, Base and Monad. Klyro's EVM wallet can send the native coin and USDC
  // only, so those are all it offers there: any other token would arrive and sit where Klyro cannot move it.
  const evmOn = new Map(ctx.cfg.EVM_WALLETS_ENABLED && ctx.cfg.STELLAR_NETWORK === 'mainnet' ? evmNets(ctx).map((e) => [e.id as string, e] as const) : [])
  const evmHome = evmOn.size ? walletAddressOf(new Uint8Array(who.publicKey)) : null
  // Bitcoin: the one address the buyer's app derived from their passkey. Only the native coin, only when they have one.
  const btcHome = btcOff(ctx) ? null : await btcAddressOf(ctx, who.id)
  // Solana: SOL and USDC, the two its wallet can send, once the buyer has made that address on their phone.
  const solHome = solOff(ctx) ? null : await solAddressOf(ctx, who.id)
  const { all } = await catalog(ctx)
  const listed = (all as { assetId: string; blockchain: string; symbol: string; decimals: number; price?: number; contractAddress?: string }[])
    .flatMap((t) => {
      const evm = evmOn.get(EVM_NET[t.blockchain] ?? '')
      if (EVM_NET[t.blockchain]) {
        if (!evm || !evmHome || !CHAINS[t.blockchain]) return []
        const native = !t.contractAddress && t.symbol === evm.native.symbol
        const usdc = t.symbol === 'USDC' && t.contractAddress?.toLowerCase() === evm.usdc.toLowerCase()
        if (!native && !usdc) return []
        return [{ assetId: t.assetId, chain: t.blockchain, chainName: CHAINS[t.blockchain].name, symbol: t.symbol, decimals: t.decimals, token: native ? null : evm.usdc.toLowerCase(), recipient: evmHome, priceUsd: t.price ?? null }]
      }
      if (t.blockchain === 'btc') {
        if (!btcHome || t.symbol !== 'BTC' || t.contractAddress || !CHAINS.btc) return []
        return [{ assetId: t.assetId, chain: 'btc', chainName: CHAINS.btc.name, symbol: 'BTC', decimals: t.decimals, token: null, recipient: btcHome, priceUsd: t.price ?? null }]
      }
      if (t.blockchain === 'sol') {
        const native = t.symbol === 'SOL' && !t.contractAddress
        if (!solHome || !CHAINS.sol || (!native && t.contractAddress !== SOL_USDC)) return []
        return [{ assetId: t.assetId, chain: 'sol', chainName: CHAINS.sol.name, symbol: t.symbol, decimals: t.decimals, token: native ? null : SOL_USDC, recipient: solHome, priceUsd: t.price ?? null, newRoute: true }]
      }
      const chain = KLYRO_CHAIN[t.blockchain]
      const recipient = chain ? mine.get(chain) : undefined
      if (!recipient || !CHAINS[t.blockchain]) return []
      return [{ assetId: t.assetId, chain: t.blockchain, chainName: CHAINS[t.blockchain].name, symbol: t.symbol, decimals: t.decimals, token: tokenOf(t), recipient, priceUsd: t.price ?? null }]
    })
    .sort((a, b) => a.chainName.localeCompare(b.chainName) || a.symbol.localeCompare(b.symbol))
  // XLM on Stellar: not a bridge route. Klyro swaps the USDC for it on Soroswap, from the paymaster, and sends it to the account.
  const xlm: BuyDestination[] = stellarNet(ctx) ? [{ assetId: XLM_ASSET, chain: 'stellar', chainName: 'Stellar', symbol: 'XLM', decimals: 7, token: null, recipient: address, priceUsd: null }] : []
  return [...listed, ...injectiveBuys(ctx, evmOn.has('injective') ? evmHome : null), ...xlm]
}

/** The Bitcoin address this person registered, or null. */
export async function btcAddressOf(ctx: Ctx, identityId: string): Promise<string | null> {
  const { rows } = await ctx.db.query<{ address: string }>('select address from btc_wallets where identity_id = $1', [identityId])
  return rows[0]?.address ?? null
}

/** The on-chain type or contract of a NEAR Intents token, to match the delivery against. */
export function tokenOf(t: { blockchain: string; symbol: string; contractAddress?: string }) {
  if (t.contractAddress) return t.contractAddress
  if (t.blockchain === 'sui' && t.symbol === 'SUI') return '0x2::sui::SUI'
  return null
}

const leastFee = (ctx: Ctx, connect: boolean) => (connect ? ctx.cfg.BUY_BRIDGE_FEE_USDC : ctx.cfg.BUY_BRIDGE_FEE_APP_USDC)

/**
 * Klyro's fee to take a purchase of `usdc` (decimal) to another chain: the bridge percentage, but never
 * less than the minimum, so it grows with the purchase. Null when both are set to 0.
 * `connect`: an app's order on the Connect API, which has a minimum of its own.
 */
export function buyBridgeFee(ctx: Ctx, usdc: string, connect: boolean) {
  const min = BigInt(Math.round(leastFee(ctx, connect) * 1e6)) * 10n
  const pct = (toUnits(usdc) * BigInt(ctx.cfg.STELLAR_BRIDGE_FEE_BPS)) / 10_000n
  const fee = pct > min ? pct : min
  return fee > 0n ? fromUnits(fee) : null
}

/** USDC the naira buys, Klyro's fees on it, and what goes into the bridge (all in 7-decimal units). */
async function split(ctx: Ctx, amountNgn: number, connect: boolean) {
  const rate = await onrampRate(ctx, { cached: true })
  const usdc = toUnits((Math.floor((amountNgn / rate) * 100) / 100).toFixed(2))
  const onrampFee = (usdc * BigInt(ctx.cfg.STELLAR_ONRAMP_FEE_BPS)) / 10_000n
  const delivered = usdc - onrampFee
  const bf = buyBridgeFee(ctx, fromUnits(delivered), connect)
  const bridgeIn = delivered - (bf ? toUnits(bf) : 0n)
  if (bridgeIn <= 0n) throw bad('That amount is too small to buy this token.')
  return { rate, usdc, onrampFee, bridgeFee: bf ? toUnits(bf) : 0n, bridgeIn }
}

export const fmt = (units: string, decimals: number) => {
  const s = units.padStart(decimals + 1, '0')
  const w = s.slice(0, s.length - decimals)
  const f = s.slice(s.length - decimals).replace(/0+$/, '')
  return f ? `${w}.${f}` : w
}

async function ocQuote(ctx: Ctx, n: StellarDeployment, d: { assetId: string; recipient: string }, amount: bigint, dry: boolean) {
  const { origin } = await catalog(ctx)
  if (!origin.USDC) throw unavailable('The bridge does not offer USDC on Stellar right now.', 'bridge_unavailable')
  return oc<{ quote: { amountOut: string; minAmountOut: string; depositAddress?: string; depositMemo?: string; deadline?: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
    method: 'POST',
    body: {
      dry,
      depositMode: 'MEMO',
      swapType: 'EXACT_INPUT',
      slippageTolerance: 100,
      originAsset: origin.USDC,
      depositType: 'ORIGIN_CHAIN',
      destinationAsset: d.assetId,
      amount: amount.toString(),
      refundTo: refundTo(ctx, n),
      refundType: 'ORIGIN_CHAIN',
      recipient: d.recipient,
      recipientType: 'DESTINATION_CHAIN',
      deadline: new Date(Date.now() + 3600_000).toISOString(),
      referral: 'klyro',
    },
  })
}

/**
 * The naira that puts at least `bridgeIn` USDC units (7 dp) into the bridge, after Klyro's buy fee and bridge fee,
 * with 2% for the rate moving, rounded up to ₦100. Display only: the next quote checks it again.
 */
export function minNgn(ctx: Ctx, rate: number, bridgeIn: bigint, connect: boolean) {
  const need = Number(bridgeIn) / 1e7
  const bps = ctx.cfg.STELLAR_BRIDGE_FEE_BPS / 10_000
  const delivered = Math.max(need + leastFee(ctx, connect), need / (1 - bps))
  return ngnFor(ctx, rate, delivered)
}

/** The naira that leaves `delivered` USDC after Klyro's buy fee, with the same room and rounding. */
export function ngnFor(ctx: Ctx, rate: number, delivered: number) {
  const usdc = delivered / (1 - ctx.cfg.STELLAR_ONRAMP_FEE_BPS / 10_000)
  return Math.ceil((usdc * rate * 1.02) / 100) * 100
}

/** XLM, Bitcoin, Solana and Injective purchases are new routes: until they have a track record, one order may be at most BUY_NEW_ROUTE_MAX_NGN. Null for other tokens. */
export function routeCapNgn(ctx: Ctx, d: { assetId: string; chain: string; newRoute?: boolean }) {
  const max = ctx.cfg.BUY_NEW_ROUTE_MAX_NGN
  return (d.assetId === XLM_ASSET || d.chain === 'btc' || d.newRoute || onInjective(d.assetId)) && max > 0 ? max : null
}

export function assertRouteCap(ctx: Ctx, d: { assetId: string; chain: string; newRoute?: boolean }, amountNgn: number) {
  const max = routeCapNgn(ctx, d)
  if (max !== null && amountNgn > max) {
    throw bad(`For now, a purchase of this token can be at most ₦${max.toLocaleString('en-NG')}. Buy USDC for a larger amount.`, 'route_limit')
  }
}

/** `recipient` is used only on Injective, where a buyer could type an address: a page opened before this still sends one, and it
 *  must go where that page said. Anywhere else it is always their own account. */
export async function findDestination(ctx: Ctx, address: string, assetId: string, recipient?: string) {
  const d = (await buyDestinations(ctx, address)).find((x) => x.assetId === assetId)
  if (!d) throw bad('Klyro cannot deliver that token to your account right now.', 'unsupported_destination')
  if (onInjective(assetId) && recipient) return { ...d, recipient: injectiveAddress(recipient) as string }
  return d
}

/** Soroswap's live price for `amountIn` USDC (7 dp units) into XLM, and the least Klyro accepts. Throws when there is no route. */
async function xlmSwapQuote(n: StellarDeployment, amountIn: bigint) {
  const t = tokens(n)
  const amounts = (await read(n, n.swapRouter, 'router_get_amounts_out', [nativeToScVal(amountIn, { type: 'i128' }), xdr.ScVal.scvVec([new StellarAddress(t.USDC.contract).toScVal(), new StellarAddress(t.XLM.contract).toScVal()])])) as bigint[]
  const out = BigInt(amounts[amounts.length - 1])
  if (out <= 0n) throw new Error('Soroswap quoted nothing')
  return { out, min: (out * BigInt(10_000 - XLM_SLIPPAGE_BPS)) / 10_000n }
}

/** What ₦amount buys of a token, delivered to the buyer's account there. Nothing is ordered. */
export async function buyQuote(ctx: Ctx, address: string, amountNgn: number, assetId: string, recipient?: string) {
  const d = await findDestination(ctx, address, assetId, recipient)
  assertRouteCap(ctx, d, amountNgn)
  return quoteTo(ctx, d, amountNgn, false)
}

/** The same for a destination already chosen (a Connect app gives its own address: ../connect/naira-settle.ts). */
export async function quoteTo(ctx: Ctx, d: BuyDestination, amountNgn: number, connect: boolean) {
  const n = stellarNet(ctx)!
  const s = await split(ctx, amountNgn, connect)
  if (d.assetId === XLM_ASSET) {
    const delivered = s.usdc - s.onrampFee
    const fee = swapFeeOn(ctx, delivered)
    const x = await xlmSwapQuote(n, delivered - fee).catch(() => {
      throw unavailable('Soroswap has no price for XLM right now. Try again in a moment, or buy USDC.', 'no_route')
    })
    return {
      amountNgn,
      rate: s.rate,
      usdc: fromUnits(s.usdc),
      fees: { klyroUsdc: fromUnits(s.onrampFee + fee), bridgeUsdc: '0' },
      expectedOut: fromUnits(x.out),
      minOut: fromUnits(x.min),
      timeEstimateSecs: 600,
      to: { chain: d.chain, chainName: d.chainName, symbol: d.symbol, recipient: d.recipient },
    }
  }
  if (onInjective(d.assetId)) {
    const q = await injectiveQuote(ctx, d.assetId, s.usdc - s.onrampFee, (need) => ngnFor(ctx, s.rate, Number(need) / 1e7))
    return {
      amountNgn,
      rate: s.rate,
      usdc: fromUnits(s.usdc),
      fees: { klyroUsdc: fromUnits(s.onrampFee + q.fee - q.network), bridgeUsdc: fromUnits(q.network) },
      expectedOut: fmt(q.out.toString(), d.decimals),
      minOut: fmt(q.min.toString(), d.decimals),
      timeEstimateSecs: 780,
      to: { chain: d.chain, chainName: d.chainName, symbol: d.symbol, recipient: d.recipient },
    }
  }
  if (suiDirect(ctx, d, Number(fromUnits(s.usdc)))) {
    // No bridge and no bridge fee: what Linq pays, less Klyro's buy fee.
    const out = fromUnits(s.usdc - s.onrampFee)
    return {
      amountNgn,
      rate: s.rate,
      usdc: fromUnits(s.usdc),
      fees: { klyroUsdc: fromUnits(s.onrampFee), bridgeUsdc: '0' },
      expectedOut: out,
      minOut: out,
      timeEstimateSecs: 180,
      to: { chain: d.chain, chainName: d.chainName, symbol: d.symbol, recipient: d.recipient },
    }
  }
  const q = await ocQuote(ctx, n, d, s.bridgeIn, true).catch((e: unknown) => {
    const m = e instanceof ApiError ? /at least (\d+)/i.exec(e.message) : null
    const least = m && minNgn(ctx, s.rate, BigInt(m[1]), connect)
    if (least) throw bad(`₦${amountNgn.toLocaleString('en-NG')} is too little to buy ${d.symbol}: the network that delivers it has a minimum. Buy at least ₦${least.toLocaleString('en-NG')}.`, 'below_minimum', { minNgn: least })
    throw e
  })
  return {
    amountNgn,
    rate: s.rate,
    usdc: fromUnits(s.usdc),
    fees: { klyroUsdc: fromUnits(s.onrampFee + s.bridgeFee), bridgeUsdc: fromUnits(s.bridgeIn - toUnits(estimateUsd(q.quote.amountOut, d))) },
    expectedOut: fmt(q.quote.amountOut, d.decimals),
    minOut: fmt(q.quote.minAmountOut, d.decimals),
    timeEstimateSecs: (q.quote.timeEstimate ?? 0) + 600,
    to: { chain: d.chain, chainName: d.chainName, symbol: d.symbol, recipient: d.recipient },
  }
}

/** The quote's output in USD (7 dp, as a string), to show the bridge's own cut; 0 when unpriced. */
function estimateUsd(amountOut: string, d: BuyDestination) {
  if (!d.priceUsd) return '0'
  return ((Number(amountOut) / 10 ** d.decimals) * d.priceUsd).toFixed(7)
}

/**
 * Linq's USDC for a buy order has reached the paymaster (onramp.ts checked it): quote live and pay the
 * bridge from the paymaster, or deliver USDC on Stellar when no route answers. Claims the order first.
 */
export async function bridgeOut(ctx: Ctx, n: StellarDeployment, o: Record<string, any>) {
  if (onInjective(o.dest_asset) && (await ctx.redis.get(waitKey(o.id)).catch(() => null))) return o
  const { rows } = await ctx.db.query(`update onramp_orders set delivered_tx = 'bridging', updated_at = now() where id = $1 and status = 'received' and delivered_tx is null returning *`, [o.id])
  if (!rows[0]) return o
  const usdcSac = tokens(n).USDC.contract
  const deliver = toUnits(o.deliver_usdc)
  const bf = buyBridgeFee(ctx, o.deliver_usdc, !!o.app_id)
  const amountIn = deliver - (bf ? toUnits(bf) : 0n)
  if (o.dest_asset === XLM_ASSET) return deliverXlm(ctx, n, o, usdcSac, deliver)
  if (onInjective(o.dest_asset)) return byCircle(ctx, n, o, usdcSac, deliver)
  let q: Awaited<ReturnType<typeof ocQuote>> | null = null
  let payTo = ''
  try {
    if (amountIn <= 0n) throw new Error('amount too small for the bridge')
    q = await ocQuote(ctx, n, { assetId: o.dest_asset, recipient: o.dest_recipient }, amountIn, false)
    const { depositAddress, depositMemo } = q.quote
    if (!depositAddress || !depositMemo || !/^G[A-Z2-7]{55}$/.test(depositAddress)) throw new Error('the bridge gave a deposit address Klyro cannot pay')
    payTo = muxed(depositAddress, depositMemo)
  } catch (e) {
    // No route right now: the buyer still gets their dollars, on Stellar.
    ctx.log.warn({ order: o.id, err: (e as Error).message }, 'buy: no bridge route; delivering USDC on Stellar')
    return usdcInstead(ctx, n, o, usdcSac, deliver, `No route to ${o.dest_symbol} on ${CHAINS[o.dest_chain]?.name ?? o.dest_chain} when your naira arrived, so it was delivered as USDC in your Stellar account.`)
  }
  const id = `brg_${o.id.replace(/^onr_/, '')}`
  const { rows: b } = await ctx.db.query(
    `insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline, fee, deposit_tx)
     values ($1,$2,$3,'USDC',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'sending') returning *`,
    [id, o.address, n.name, fromUnits(amountIn), o.dest_asset, o.dest_chain, o.dest_symbol, o.dest_recipient, q.quote.depositAddress, q.quote.depositMemo, payTo, q.quote.amountOut, q.quote.minAmountOut, o.dest_decimals, q.quote.deadline ?? new Date(Date.now() + 3600_000).toISOString(), bf],
  )
  await ctx.db.query('update onramp_orders set bridge_id = $2 where id = $1', [o.id, b[0].id])
  try {
    const sent = await paymasterTransfer(n, usdcSac, payTo, amountIn, await track(ctx, `buy-bridge:${o.id}`))
    await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash: sent.hash, depositAddress: q.quote.depositAddress, memo: q.quote.depositMemo } }).catch((e) =>
      ctx.log.warn({ order: id, err: (e as Error).message }, 'bridge deposit notice failed; 1Click also watches the chain'),
    )
    await ctx.db.query(`update bridge_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1`, [id, sent.hash])
    const done = await ctx.db.query(`update onramp_orders set status = 'delivered', delivered_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    return done.rows[0]
  } catch (e) {
    // Leave it claimed: a payment that may have gone through must be checked by a person, not retried.
    await ctx.db.query(`update bridge_orders set error = $2, updated_at = now() where id = $1`, [id, `paying the bridge failed: ${(e as Error).message.slice(0, 160)}`])
    const done = await ctx.db.query(`update onramp_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, `paying the bridge failed: ${(e as Error).message.slice(0, 160)}`])
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'buy: paying the bridge failed')
    return done.rows[0]
  }
}

/** Injective: handed to Circle's road, which follows itself to the end or pays the buyer back. Refused before it starts: USDC on Stellar. */
/** The Injective route is tried this many times, this far apart, before the buyer gets USDC instead of what they asked for. */
const ROUTE_TRIES = 8
const ROUTE_WAIT_SECS = 30
const waitKey = (id: string) => `buy:wait:${id}`

/** Puts an order back for another try. False when it has had them all, or they can't be counted. */
async function tryLater(ctx: Ctx, id: string) {
  try {
    const tries = await ctx.redis.incr(`buy:tries:${id}`)
    await ctx.redis.expire(`buy:tries:${id}`, 86_400)
    if (tries >= ROUTE_TRIES) return false
    await ctx.redis.set(waitKey(id), '1', 'EX', ROUTE_WAIT_SECS)
    return true
  } catch {
    return false
  }
}

async function byCircle(ctx: Ctx, n: StellarDeployment, o: Record<string, any>, usdcSac: string, deliver: bigint) {
  let t: Record<string, any>
  try {
    t = await deliverInjective(ctx, n, o, deliver)
  } catch (e) {
    ctx.log.warn({ order: o.id, err: (e as Error).message }, 'buy: Injective route not started')
    // A transfer that exists may have moved the money: it is taken up again as it is, never paid a second way.
    const begun = await ctx.db.query('select 1 from cctp_transfers where request_id = $1', [`buy:${o.id}`])
    if (begun.rows.length) return o
    // A price or a node that didn't answer usually does a moment later. Too little for the route never gets better.
    if ((e as { code?: string }).code !== 'below_minimum' && (await tryLater(ctx, o.id))) {
      const back = await ctx.db.query(`update onramp_orders set delivered_tx = null, updated_at = now() where id = $1 and delivered_tx = 'bridging' returning *`, [o.id])
      return back.rows[0] ?? o
    }
    return usdcInstead(ctx, n, o, usdcSac, deliver, `${o.dest_symbol} could not be delivered on Injective when your naira arrived, so it was delivered as USDC in your Stellar account.`)
  }
  const done = await ctx.db.query(`update onramp_orders set status = 'delivered', delivered_tx = $2, error = null, updated_at = now() where id = $1 returning *`, [o.id, t.burn_tx ?? t.refund_tx ?? t.id])
  return done.rows[0]
}

/** The buyer still gets their dollars: USDC to their Stellar account, with `note` saying why. A failure here is left for a person. */
async function usdcInstead(ctx: Ctx, n: StellarDeployment, o: Record<string, any>, usdcSac: string, deliver: bigint, note: string) {
  try {
    const sent = await paymasterTransfer(n, usdcSac, o.address, deliver, await track(ctx, `buy-direct:${o.id}`))
    const done = await ctx.db.query(`update onramp_orders set status = 'delivered', delivered_tx = $2, error = $3, updated_at = now() where id = $1 returning *`, [o.id, sent.hash, note])
    return done.rows[0]
  } catch (e2) {
    const done = await ctx.db.query(`update onramp_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, `delivering USDC instead failed: ${(e2 as Error).message.slice(0, 160)}`])
    ctx.log.error({ order: o.id, err: (e2 as Error).message }, 'buy: fallback delivery failed')
    return done.rows[0]
  }
}

/**
 * XLM: the paymaster swaps the buyer's USDC for XLM on Soroswap (at least the live quote less 1%), then sends the XLM to
 * their account. If the swap cannot run (no route, price moved), they get USDC instead. Once the swap has happened the
 * USDC is gone, so a failed XLM transfer is never retried by itself: it is recorded for a person, with the swap's hash.
 */
async function deliverXlm(ctx: Ctx, n: StellarDeployment, o: Record<string, any>, usdcSac: string, deliver: bigint) {
  const t = tokens(n)
  // Already swapped (an earlier attempt): never swap again, only send what the swap paid out.
  if (o.swap_out) return sendXlm(ctx, n, o, BigInt(o.swap_out), o.swap_tx ?? '')
  const amountIn = deliver - swapFeeOn(ctx, deliver)
  let out: bigint
  let swapHash: string
  try {
    if (amountIn <= 0n) throw new Error('amount too small to swap')
    const x = await xlmSwapQuote(n, amountIn)
    const me = new StellarAddress(n.paymaster.publicKey()).toScVal()
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 300)
    const sent = await paymasterInvoke(
      n,
      n.swapRouter,
      'swap_exact_tokens_for_tokens',
      [nativeToScVal(amountIn, { type: 'i128' }), nativeToScVal(x.min, { type: 'i128' }), xdr.ScVal.scvVec([new StellarAddress(t.USDC.contract).toScVal(), new StellarAddress(t.XLM.contract).toScVal()]), me, nativeToScVal(deadline, { type: 'u64' })],
      await track(ctx, `buy-xlm-swap:${o.id}`),
    )
    const amounts = sent.returnValue as bigint[] | undefined
    out = amounts?.length ? BigInt(amounts[amounts.length - 1]) : x.min
    swapHash = sent.hash
    // Saved before anything else, so a failed send is retried from this and the swap is never repeated.
    await ctx.db.query('update onramp_orders set swap_out = $2, swap_tx = $3, updated_at = now() where id = $1', [o.id, out.toString(), swapHash])
  } catch (e) {
    ctx.log.warn({ order: o.id, err: (e as Error).message }, 'buy: XLM swap did not run; delivering USDC on Stellar')
    return usdcInstead(ctx, n, o, usdcSac, deliver, 'Klyro could not swap to XLM when your naira arrived, so it was delivered as USDC in your Stellar account. You can swap it to XLM in Klyro.')
  }
  return sendXlm(ctx, n, o, out, swapHash)
}

/** Sends the XLM a swap paid out to the buyer. A failure is recorded and retried by retryXlmSends. */
async function sendXlm(ctx: Ctx, n: StellarDeployment, o: Record<string, any>, out: bigint, swapHash: string) {
  try {
    const sent = await paymasterTransfer(n, tokens(n).XLM.contract, o.address, out, await track(ctx, `buy-xlm-send:${o.id}`))
    const done = await ctx.db.query(`update onramp_orders set status = 'delivered', delivered_tx = $2, delivered_amount = $3, error = null, updated_at = now() where id = $1 returning *`, [o.id, sent.hash, fromUnits(out)])
    return done.rows[0]
  } catch (e) {
    const why = `swapped to XLM (${swapHash}) but sending the XLM failed: ${(e as Error).message.slice(0, 140)}. Klyro tries again by itself.`
    const done = await ctx.db.query(`update onramp_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, why])
    ctx.log.error({ order: o.id, swapHash, err: (e as Error).message }, 'buy: XLM swapped but not sent')
    return done.rows[0]
  }
}

/**
 * Worker sweep over purchases claimed for delivery that stopped part way (called by healTick):
 *  - swapped but the XLM was not sent, and no send is waiting on the chain: send it again from the saved amount;
 *  - claimed, nothing signed (a crash, or the fallback USDC send failed before it was signed): let the worker take it again;
 *  - claimed for a long time with no error: flag it so staff see it.
 */
export async function healBuys(ctx: Ctx) {
  const n = stellarNet(ctx)
  if (!n) return
  const { rows: sends } = await ctx.db.query(
    `select o.* from onramp_orders o
      where o.delivered_tx = 'bridging' and o.swap_out is not null and o.updated_at < now() - interval '5 minutes'
        and not exists (select 1 from payouts p where p.key = 'buy-xlm-send:' || o.id and not p.done)
      limit 10`,
  )
  for (const o of sends) await sendXlm(ctx, n, o, BigInt(o.swap_out), o.swap_tx ?? '').catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'buy: XLM resend failed'))
  await ctx.db.query(
    `update onramp_orders o set delivered_tx = null, error = null, updated_at = now()
      where o.delivered_tx = 'bridging' and o.bridge_id is null and o.swap_out is null and o.updated_at < now() - interval '15 minutes'
        and not exists (select 1 from payouts p where p.key in ('buy-direct:' || o.id, 'buy-xlm-swap:' || o.id) and p.hash is not null)`,
  )
  await ctx.db.query(
    `update onramp_orders set error = 'This purchase has been stuck for over an hour. Klyro support is checking it by hand; your money is safe.', updated_at = now()
      where delivered_tx = 'bridging' and error is null and updated_at < now() - interval '1 hour'`,
  )
}

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
type Verify = (ctx: Ctx, tx: string, recipient: string, token: string | null) => Promise<boolean>

/**
 * Arrival on an EVM chain. USDC: the receipt holds a Transfer of that token to the recipient. Native coin: the
 * transaction pays the recipient directly, or (a solver paying through a contract) the recipient's balance
 * rose in the transaction's block. A receipt that is not there yet throws, so the worker tries again.
 */
export const evmArrived =
  (id: string): Verify =>
  async (ctx, tx, recipient, token) => {
    const n = evmNet(ctx, id)
    if (!n || !/^0x[0-9a-fA-F]{64}$/.test(tx)) return false
    const c = publicClient(n)
    const r = await c.getTransactionReceipt({ hash: tx as Hex })
    if (r.status !== 'success') return false
    const to = recipient.toLowerCase()
    if (token) return r.logs.some((l) => l.address.toLowerCase() === token.toLowerCase() && l.topics[0] === TRANSFER && !!l.topics[2] && `0x${l.topics[2].slice(26)}`.toLowerCase() === to && BigInt(l.data) > 0n)
    const t = await c.getTransaction({ hash: tx as Hex })
    if (t.to?.toLowerCase() === to && t.value > 0n) return true
    const at = (blockNumber: bigint) => c.getBalance({ address: recipient as Address, blockNumber })
    return (await at(r.blockNumber)) > (await at(r.blockNumber - 1n))
  }

/** Arrival checks, per Klyro chain: did this transaction give the recipient the token? */
const VERIFY: Record<string, Verify> = {
  ethereum: evmArrived('ethereum'),
  base: evmArrived('base'),
  monad: evmArrived('monad'),
  btc: (ctx, tx, recipient) => btcArrived(ctx, tx, recipient),
  sol: solArrived,
  async sui(ctx, tx, recipient, token) {
    const n = suiNet(ctx)
    if (!n || n.name !== 'mainnet') return false
    const r = await n.client.getTransaction({ digest: tx, include: { balanceChanges: true } })
    const t = r.$kind === 'Transaction' ? r.Transaction : null
    if (!t?.status.success) return false
    return (t.balanceChanges ?? []).some(
      (c) => normalizeSuiAddress(c.address) === normalizeSuiAddress(recipient) && BigInt(c.amount) > 0n && (!token || normalizeStructTag(c.coinType) === normalizeStructTag(token)),
    )
  },
}

/** True when Klyro checks an arrival on this NEAR Intents chain itself; elsewhere the bridge's own word is used. */
export const verifiesArrival = (chain: string) => !!VERIFY[KLYRO_CHAIN[chain] ?? '']

/** Marks bridged buys arrived once the destination chain confirms it (worker). */
export async function buyVerifyTick(ctx: Ctx) {
  const { rows } = await ctx.db.query(
    `select b.id, b.dest_tx, b.recipient, o.dest_chain, o.dest_token from bridge_orders b join onramp_orders o on o.bridge_id = b.id
      where b.status = 'success' and b.dest_tx is not null and b.dest_verified_at is null order by b.updated_at limit 20`,
  )
  for (const r of rows) {
    const check = VERIFY[KLYRO_CHAIN[r.dest_chain] ?? '']
    if (!check) continue
    try {
      if (await check(ctx, r.dest_tx, r.recipient, r.dest_token)) await ctx.db.query('update bridge_orders set dest_verified_at = now() where id = $1', [r.id])
    } catch (e) {
      ctx.log.warn({ order: r.id, err: (e as Error).message }, 'buy: arrival check failed; will retry')
    }
  }
}

export type BuyStage = 'AWAITING_DEPOSIT' | 'PROCESSING' | 'SETTLING' | 'COMPLETED' | 'REFUNDED' | 'FAILED'

/** One status for the whole purchase, from the naira order and (if any) its bridge. */
export function buyStage(o: Record<string, any>, b: Record<string, any> | null, t: Record<string, any> | null = null): BuyStage {
  switch (o.status) {
    case 'awaiting_payment':
      return 'AWAITING_DEPOSIT'
    case 'processing':
    case 'received':
    case 'refunding':
      return 'PROCESSING'
    case 'refunded':
      return 'REFUNDED'
    case 'failed':
    case 'expired':
      return 'FAILED'
  }
  // Over Circle to Injective: that transfer says how it ended.
  if (t) return t.status === 'completed' ? 'COMPLETED' : t.status === 'refunded' ? 'REFUNDED' : 'SETTLING'
  // Delivered: to Stellar directly (done), or handed to the bridge.
  if (!o.dest_asset || !b) return o.dest_asset && o.delivered_tx === 'bridging' ? 'PROCESSING' : 'COMPLETED'
  if (b.status === 'success') return b.dest_verified_at ? 'COMPLETED' : 'SETTLING'
  if (b.status === 'refunded') return 'REFUNDED'
  if (b.status === 'failed' || b.status === 'expired') return 'FAILED'
  return 'SETTLING'
}

/** A purchase as the buyer sees it. */
export function publicBuy(o: Record<string, any>, b: Record<string, any> | null, t: Record<string, any> | null = null) {
  const x = t ? publicTransfer(t) : null
  // An XLM purchase whose swap could not run was delivered as USDC, with a note saying so.
  const gotUsdcInstead = !b && !t && (o.dest_asset === XLM_ASSET || onInjective(o.dest_asset)) && o.status === 'delivered' && !o.delivered_amount
  return {
    id: o.id,
    stage: buyStage(o, b, t),
    amountNgn: o.amount_ngn,
    usdc: o.deliver_usdc,
    payTo: { bank: o.pay_bank, accountNumber: o.pay_account, accountName: o.pay_account_name },
    expiresAt: o.expires_at,
    to: o.dest_asset
      ? { chain: o.dest_chain, chainName: o.dest_chain === 'stellar' ? 'Stellar' : o.dest_chain === 'injective' ? 'Injective' : (CHAINS[o.dest_chain]?.name ?? o.dest_chain), symbol: gotUsdcInstead ? 'USDC' : o.dest_symbol, recipient: o.dest_recipient }
      : { chain: 'stellar', chainName: 'Stellar', symbol: 'USDC', recipient: o.address },
    expectedOut: x ? (x.swap ? (x.swap.out ?? x.swap.minOut) : (x.received ?? x.amount)) : b ? fmt(b.amount_out, b.dest_decimals) : gotUsdcInstead ? o.deliver_usdc : (o.delivered_amount ?? (o.dest_asset && !o.settle_address ? null : o.deliver_usdc)),
    destTx: t?.swap_tx ?? t?.mint_tx ?? b?.dest_tx ?? (o.settle_address && o.status === 'delivered' ? o.delivered_tx : null),
    refund: x ? (x.refund ? { usdc: x.refund.amount, tx: x.refund.tx } : null) : b?.refund_amount ? { usdc: fromUnits(BigInt(b.refund_amount)), tx: b.refund_tx } : null,
    note: o.error ?? b?.error ?? (t?.status === 'completed' ? null : t?.error) ?? null,
    createdAt: o.created_at,
  }
}
