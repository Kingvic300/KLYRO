/**
 * Receiving BTC, USDT, USDC and MON from other chains into a Klyro account, as USDC on Stellar, through
 * NEAR Intents 1Click (a solver network, not Circle CCTP).
 *
 *   1. quoteIn: a real 1Click quote. 1Click answers with a one-time deposit address on the source
 *      chain. The sender also gives their own address there: 1Click refunds a failed swap to it,
 *      so Klyro never holds the source coin.
 *   2. The sender pays the deposit address from any wallet or exchange.
 *   3. bridgeInTick follows the swap. 1Click delivers USDC to Klyro's paymaster and names the Stellar
 *      transaction. Klyro reads that exact transaction from Horizon for the USDC the paymaster really
 *      received (never 1Click's number alone), then pays the account that minus Klyro's fee.
 *
 * 1Click can take most of a minute to say so after the USDC has landed. Until then Klyro looks for it itself (landed), and
 * pays early only when one payment from the bridge and one order can belong together; otherwise it waits for 1Click.
 *
 * An order can name someone else to pay (`pay_to`): the same USDC goes to their Stellar address instead. If they can no longer
 * take USDC by then, it goes to the wallet that paid.
 *
 * Crediting is claimed before it is sent and never repeated when its outcome is unknown. A delivery
 * transaction can back only one order (unique `dest_tx`). Matching is by transaction, never by memo,
 * so nothing else the paymaster receives can be mistaken for a deposit.
 */
import { tx } from '../../data/db'
import { neverPaid, track } from './payouts'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { fromUnits } from './actions'
import { CHAINS, bridgeOff, catalog, oc } from './bridge'
import { bridgeRoutes, bridgeRoutesTick, minUsdIn } from './bridge-routes'
import { paymasterTransfer } from './core'
import { event } from './events'
import { tellLanded } from './push'
import { checkPayTo, takesUsdc } from './pay-other'
import { stellarNet, tokens, type StellarDeployment } from './net'

const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const
export const USDC_ISSUER = { mainnet: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', testnet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' } as const
/** What can be received: the dollar stablecoins wherever 1Click carries them, and network coins from their own chains. */
const SOURCES = new Set(['BTC', 'USDT', 'USDC', 'MON', 'ETH', 'POL', 'AVAX', 'SOL', 'BNB', 'TRX', 'SUI', 'APT', 'STRK'])
/** A network coin is taken only where it is native, never a wrapped copy elsewhere. */
const HOME: Record<string, string[]> = { BTC: ['btc'], MON: ['monad'], ETH: ['eth', 'base', 'arb', 'op'], POL: ['pol'], AVAX: ['avax'], SOL: ['sol'], BNB: ['bsc'], TRX: ['tron'], SUI: ['sui'], APT: ['aptos'], STRK: ['starknet'] }
/** Bitcoin needs confirmations; stablecoin chains settle in minutes. */
const deadlineFor = (chain: string) => new Date(Date.now() + (chain === 'btc' ? 6 : 2) * 3600_000)
/** After the deadline, 1Click may still see a late deposit (and refund it): keep looking this long. */
const GRACE_MS = 24 * 3600_000

type Status = 'awaiting_deposit' | 'deposited' | 'processing' | 'incomplete' | 'received' | 'credited' | 'refunded' | 'failed' | 'expired' | 'requires_attention'
const FROM_1CLICK: Record<string, Status> = { PENDING_DEPOSIT: 'awaiting_deposit', KNOWN_DEPOSIT_TX: 'deposited', PROCESSING: 'processing', INCOMPLETE_DEPOSIT: 'incomplete', REFUNDED: 'refunded', FAILED: 'failed' }

export interface Source {
  assetId: string
  chain: string
  chainName: string
  symbol: string
  decimals: number
  /** The token's contract, so a wallet pays with that very token: Optimism has two called USDT. */
  token?: string
  /** The bridge's minimum right now, in dollars, when it is more than a few. */
  minUsd?: number
}

/** Every coin 1Click lists that Klyro takes. network coins only from their own chains, never a wrapped copy. */
async function listed(ctx: Ctx): Promise<Source[]> {
  const list = await catalog(ctx).then((c) => c.all)
  return list
    // USD₮0 is Tether's own USDT on Arbitrum and Monad, the only one there. Optimism lists the older one as USDT, and that stays.
    .map((t) => (t.symbol === 'USDT0' && ['arb', 'monad'].includes(t.blockchain) ? { ...t, symbol: 'USDT' } : t))
    .filter((t) => t.blockchain in CHAINS && SOURCES.has(t.symbol) && (!HOME[t.symbol] || HOME[t.symbol].includes(t.blockchain)))
    .map((t) => ({ assetId: t.assetId, chain: t.blockchain, chainName: CHAINS[t.blockchain].name, symbol: t.symbol, decimals: t.decimals, ...(t.contractAddress ? { token: t.contractAddress } : {}) }))
    .sort((a, b) => (a.symbol === 'BTC' ? -1 : b.symbol === 'BTC' ? 1 : 0) || a.symbol.localeCompare(b.symbol) || a.chainName.localeCompare(b.chainName))
}

/** Everything that can be received now: what 1Click lists, without the coins it has no route for. */
export async function sources(ctx: Ctx): Promise<Source[]> {
  const [list, routes] = await Promise.all([listed(ctx), bridgeRoutes(ctx)])
  return list.filter((s) => !routes.in[s.assetId]?.off).map((s) => (routes.in[s.assetId]?.minUsd ? { ...s, minUsd: routes.in[s.assetId].minUsd } : s))
}

/** Checks which coins the bridge takes, both ways. It asks about all of them, so a hidden one comes back by itself. */
export const routesTick = async (ctx: Ctx) => (bridgeOff(ctx) ? undefined : bridgeRoutesTick(ctx, { in: await listed(ctx) }))

/** Decimal string → integer units, exactly (no floats). */
function toBase(amount: string, decimals: number) {
  if (!/^\d+(\.\d+)?$/.test(amount)) throw bad('Enter an amount like 0.005 or 150.')
  const [w, f = ''] = amount.split('.')
  if (f.length > decimals) throw bad(`At most ${decimals} decimals.`)
  return BigInt(w + f.padEnd(decimals, '0'))
}
const fmt = (units: string | bigint, decimals: number) => {
  const s = BigInt(units).toString().padStart(decimals + 1, '0')
  const f = s.slice(-decimals).replace(/0+$/, '')
  return f ? `${s.slice(0, -decimals)}.${f}` : s.slice(0, -decimals)
}

/** What Klyro keeps of `units` USDC received: the percentage and the flat fee. */
export const feeIn = (ctx: Ctx, units: bigint) => (units * BigInt(ctx.cfg.STELLAR_BRIDGE_FEE_BPS)) / 10_000n + BigInt(Math.round(ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC * 1e6)) * 10n

/** Who the USDC goes to: the wallet itself, or the person it is paying. */
export const paidTo = (o: Record<string, any>): string => (o.pay_to && !o.paid_back ? o.pay_to : o.address)
/** What is left of `units` after the fees fixed when the order was made. */
const net = (o: Record<string, any>, units: bigint) => {
  const left = units - (units * BigInt(o.fee_bps)) / 10_000n - BigInt(o.flat_fee_units ?? '0')
  return left > 0n ? left : 0n
}
const brief = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

export function publicIn(o: Record<string, any>) {
  const fee = o.fee_units ? BigInt(o.fee_units) : null
  return {
    id: o.id as string,
    from: { chain: o.origin_chain as string, chainName: CHAINS[o.origin_chain]?.name ?? o.origin_chain, symbol: o.origin_symbol as string },
    amount: o.amount_in as string,
    /** No set amount: any deposit of at least `amount` is swapped. */
    flexible: !!o.flexible,
    // Where the sender pays, and exactly how much.
    deposit: { address: o.deposit_address as string, memo: (o.deposit_memo as string | null) ?? null },
    refundTo: o.refund_to as string,
    /** Someone else's Stellar address this pays, and whether it came back to the wallet because they could not take it. */
    payTo: (o.pay_to as string | null) ?? null,
    paidBack: !!o.paid_back,
    /** After Klyro's fee. */
    netUsdc: fmt(net(o, BigInt(o.amount_out)), 7),
    minNetUsdc: fmt(net(o, BigInt(o.min_amount_out)), 7),
    expectedUsdc: fmt(o.amount_out, 7),
    minUsdc: fmt(o.min_amount_out, 7),
    klyroFeeBps: o.fee_bps as number,
    klyroFlatUsdc: fmt(o.flat_fee_units ?? '0', 7),
    status: o.status as Status,
    received: o.received_units ? fmt(o.received_units, 7) : null,
    credited: o.received_units && fee !== null ? fmt(BigInt(o.received_units) - fee, 7) : null,
    originTx: o.origin_tx ?? null,
    destTx: o.dest_tx ?? null,
    creditTx: o.credit_tx && o.credit_tx !== 'sending' ? o.credit_tx : null,
    error: o.error ?? null,
    deadline: new Date(o.deadline).toISOString(),
    createdAt: new Date(o.created_at).toISOString(),
  }
}

/** XLM on Stellar. Only a cash-out takes it: into a Klyro account it is simply sent. */
const xlmSource = async (ctx: Ctx): Promise<Source[]> => {
  const { origin } = await catalog(ctx)
  return origin.XLM ? [{ assetId: origin.XLM, chain: 'stellar', chainName: 'Stellar', symbol: 'XLM', decimals: 7 }] : []
}
/** Everything a cash-out can be paid with through the bridge. */
export const cashoutSources = async (ctx: Ctx) => [...(await xlmSource(ctx)), ...(await sources(ctx))]
/** For a receiving order that pays for a cash-out: refuses what could not be paid out, from the likely and the least USDC after Klyro's fee. */
export type CashoutCheck = (expected: bigint, least: bigint) => void

/** Checks the request and asks 1Click for its price; `dry` opens no deposit address. */
export async function priceIn(ctx: Ctx, address: string, i: { sourceAsset: string; amount?: string; refundTo: string; slippageBps?: number; payTo?: string }, dry: boolean, cashout?: CashoutCheck) {
  const why = bridgeOff(ctx)
  if (why) throw unavailable(why, 'bridge_off')
  const n = stellarNet(ctx)!
  const src = (await (cashout ? cashoutSources(ctx) : sources(ctx))).find((s) => s.assetId === i.sourceAsset)
  if (!src) throw bad('Klyro cannot receive that token.')
  // On Stellar the caller has checked it: the account must exist, too.
  if (src.chain !== 'stellar' && !CHAINS[src.chain].address.test(i.refundTo)) throw bad(`The refund address must be your own ${src.chainName} address: if the swap fails, 1Click sends the ${src.symbol} back there.`)
  const firstTime = i.payTo ? await checkPayTo(ctx, n, address, i.payTo) : false
  if (i.payTo && !i.amount?.trim()) throw bad('Enter an amount.')
  const usdc = (await catalog(ctx)).origin.USDC
  if (!usdc) throw unavailable('The bridge does not offer USDC on Stellar right now.', 'bridge_unavailable')
  const flexible = !i.amount?.trim()
  const deadline = deadlineFor(src.chain)
  const ask = (units: bigint) => oc<{ quote: { amountIn: string; amountOut: string; minAmountOut: string; depositAddress?: string; depositMemo?: string; deadline?: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
    method: 'POST',
    body: {
      dry,
      // Payments on Stellar share one address and are told apart by the memo.
      depositMode: src.chain === 'stellar' ? 'MEMO' : 'SIMPLE',
      swapType: flexible ? 'FLEX_INPUT' : 'EXACT_INPUT',
      slippageTolerance: i.slippageBps ?? 100,
      originAsset: src.assetId,
      depositType: 'ORIGIN_CHAIN',
      destinationAsset: usdc,
      amount: units.toString(),
      refundTo: i.refundTo,
      refundType: 'ORIGIN_CHAIN',
      recipient: n.paymaster.publicKey(),
      recipientType: 'DESTINATION_CHAIN',
      deadline: deadline.toISOString(),
      referral: 'klyro',
    },
  })
  // 1Click names its minimum in the coin's smallest units ("try at least 8300").
  const minimum = (e: unknown) => (e instanceof ApiError ? /at least (\d+)/i.exec(e.message)?.[1] : undefined)
  const priceOf = async () => (await catalog(ctx)).all.find((t) => t.assetId === src.assetId)?.price
  /** `usd` dollars of the coin, a little over so a price move doesn't put it under. */
  const worth = (usd: number, price: number) => toBase(((usd * 1.02) / price).toFixed(Math.min(src.decimals, 8)), src.decimals)
  let units: bigint
  let q: Awaited<ReturnType<typeof ask>>
  if (flexible) {
    // Quote for about $5 of the coin; if that is under the bridge's minimum, quote the minimum. Any deposit above it is taken.
    const price = await priceOf()
    units = !price ? 0n : src.minUsd ? worth(src.minUsd, price) : toBase((5 / price).toFixed(Math.min(src.decimals, 8)), src.decimals)
    if (units <= 0n) units = 1n
    try {
      q = await ask(units)
    } catch (e) {
      const m = minimum(e)
      const usd = minUsdIn(e)
      if (m) units = BigInt(m)
      else if (usd && price) units = worth(usd, price)
      else throw e
      q = await ask(units)
    }
  } else {
    units = toBase(i.amount!, src.decimals)
    if (units <= 0n) throw bad('Enter an amount above zero.')
    q = await ask(units).catch(async (e: unknown) => {
      // Say the minimum in the coin.
      const m = minimum(e)
      if (m) throw bad(`That is below the bridge's minimum. Send at least ${fmt(m, src.decimals)} ${src.symbol}.`)
      const usd = minUsdIn(e)
      const price = usd ? await priceOf() : undefined
      if (usd) throw bad(`${src.symbol} on ${src.chainName} has a $${usd} minimum right now.${price ? ` Send at least ${Number(((usd * 1.02) / price).toPrecision(4))} ${src.symbol}.` : ''}`)
      throw e
    })
  }
  const flat = BigInt(Math.round(ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC * 1e6)) * 10n
  if (i.payTo && net({ fee_bps: ctx.cfg.STELLAR_BRIDGE_FEE_BPS, flat_fee_units: flat }, BigInt(q.quote.minAmountOut)) <= 0n) throw bad('That is too small: the fee would take all of it. Send more.')
  const fees = { fee_bps: ctx.cfg.STELLAR_BRIDGE_FEE_BPS, flat_fee_units: flat }
  cashout?.(net(fees, BigInt(q.quote.amountOut)), net(fees, BigInt(q.quote.minAmountOut)))
  return { q, n, src, units, flexible, deadline, firstTime, flat }
}

/** What would arrive, after Klyro's fee, for a screen to show while the amount is typed. Nothing is created. */
export async function previewIn(ctx: Ctx, address: string, i: { sourceAsset: string; amount: string; refundTo: string; payTo?: string }) {
  const { q, flat } = await priceIn(ctx, address, i, true)
  const fees = { fee_bps: ctx.cfg.STELLAR_BRIDGE_FEE_BPS, flat_fee_units: flat }
  return { price: { netUsdc: fmt(net(fees, BigInt(q.quote.amountOut)), 7), minNetUsdc: fmt(net(fees, BigInt(q.quote.minAmountOut)), 7) } }
}

/**
 * A quote and a deposit address for receiving `amount` of `sourceAsset` into `address`. With no amount the
 * address takes any deposit above the bridge's minimum (1Click FLEX_INPUT); the credit is what arrives either way.
 * `viaLink`: someone paying a payment link asked for it, not the wallet's owner.
 */
export async function quoteIn(ctx: Ctx, address: string, i: { sourceAsset: string; amount?: string; refundTo: string; slippageBps?: number; payTo?: string }, viaLink = false, cashout?: CashoutCheck) {
  const { q, n, src, units, flexible, deadline, firstTime, flat } = await priceIn(ctx, address, i, false, cashout)
  // A Stellar deposit with no memo could not be told from anyone else's.
  if (!q.quote.depositAddress || (src.chain === 'stellar' && !q.quote.depositMemo)) throw unavailable('The bridge gave no deposit address.', 'bridge_unavailable')
  const id = `bin_${randomToken(8)}`
  const { rows } = await ctx.db.query(
    `insert into bridge_in_orders (id, address, network, origin_asset, origin_chain, origin_symbol, origin_decimals, amount_in, refund_to, deposit_address, deposit_memo, amount_out, min_amount_out, fee_bps, deadline, flat_fee_units, flexible, via_link, pay_to, for_cashout)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning *`,
    [id, address, n.name, src.assetId, src.chain, src.symbol, src.decimals, fmt(units, src.decimals), i.refundTo, q.quote.depositAddress, q.quote.depositMemo ?? null, q.quote.amountOut, q.quote.minAmountOut, ctx.cfg.STELLAR_BRIDGE_FEE_BPS, q.quote.deadline ?? deadline.toISOString(), flat.toString(), flexible, viaLink, i.payTo ?? null, !!cashout],
  )
  return { order: publicIn(rows[0]), timeEstimateSecs: q.quote.timeEstimate ?? null, ...(i.payTo ? { firstTime } : {}) }
}

/** USDC (7-decimal units) the paymaster received in Stellar transaction `hash`, read from Horizon. */
export async function receivedIn(ctx: Ctx, n: StellarDeployment, hash: string): Promise<bigint> {
  const r = await ctx.fetch(`${HORIZON[n.name as 'mainnet' | 'testnet']}/transactions/${hash}/effects?limit=200`, { signal: AbortSignal.timeout(15_000) })
  if (r.status === 404) return 0n
  if (!r.ok) throw new Error(`Horizon answered ${r.status}`)
  const j = (await r.json()) as { _embedded: { records: { type: string; account?: string; amount?: string; asset_code?: string; asset_issuer?: string }[] } }
  const me = n.paymaster.publicKey()
  const issuer = USDC_ISSUER[n.name as 'mainnet' | 'testnet']
  let total = 0n
  for (const e of j._embedded.records)
    if (e.type === 'account_credited' && e.account === me && e.asset_code === 'USDC' && e.asset_issuer === issuer && e.amount) {
      const [w, f = ''] = e.amount.split('.')
      total += BigInt(w + f.padEnd(7, '0').slice(0, 7))
    }
  return total
}

/** A send error after which the credit surely did not land. */
const surelyNotSent = (e: unknown) => /simulation|send failed|ended as (FAILED|EXPIRED|NOT_FOUND)/i.test((e as Error).message ?? '')

/** Pays the account, or the person it is paying, what arrived, minus Klyro's fee, once. */
async function credit(ctx: Ctx, n: StellarDeployment, o: Record<string, any>) {
  if (o.for_cashout) {
    const done = await (await import('./cashout-any')).arrived(ctx, o)
    if (done) return done
    // No cash-out was ever opened for it: it is the account's money like any other.
  }
  const { rows, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query(`update bridge_in_orders set credit_tx = 'sending', updated_at = now() where id = $1 and status = 'received' and credit_tx is null returning *`, [o.id])
    return { rows: r.rows, signed: r.rows[0] ? await track(ctx, `bridge-in:${o.id}`, c) : undefined }
  })
  if (!rows[0]) return o
  const to = paidTo(rows[0])
  const other = to !== o.address
  const received = BigInt(o.received_units)
  // The percentage and the flat fee fixed at quote time; never more than what arrived.
  const fee = [(received * BigInt(o.fee_bps)) / 10_000n + BigInt(o.flat_fee_units ?? '0')].map((f) => (f > received ? received : f))[0]
  try {
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, to, received - fee, signed)
    const up = await ctx.db.query(`update bridge_in_orders set status = 'credited', credit_tx = $2, fee_units = $3, error = null, updated_at = now() where id = $1 returning *`, [o.id, sent.hash, fee.toString()])
    const coins = `${o.flexible ? '' : `${o.amount_in} `}${o.origin_symbol} on ${CHAINS[o.origin_chain]?.name ?? o.origin_chain}`
    if (other) {
      await event(ctx, { address: o.address, kind: 'bridge', title: `Sent ${fromUnits(received - fee)} USDC to ${brief(to)} from ${coins}`, detail: { orderId: o.id, from: o.origin_chain, recipient: to }, txHash: sent.hash, status: 'confirmed' })
      void tellLanded(ctx, o.address, { id: o.id, title: 'Your payment arrived', body: `${brief(to)} got ${fromUnits(received - fee)} USDC.` })
      return up.rows[0]
    }
    await event(ctx, { address: o.address, kind: 'bridge', title: `Received ${fromUnits(received - fee)} USDC from ${coins}`, detail: { orderId: o.id, from: o.origin_chain }, txHash: sent.hash, status: 'confirmed' })
    void tellLanded(ctx, o.address, { id: o.id, title: `${fromUnits(received - fee)} USDC landed`, body: o.paid_back ? `${brief(o.pay_to)} could not take USDC, so it is in your balance.` : `Your ${o.origin_symbol} is now USDC in your balance.` })
    return up.rows[0]
  } catch (e) {
    const msg = (e as Error).message.slice(0, 160)
    if (surelyNotSent(e) && (await neverPaid(ctx, `bridge-in:${o.id}`))) {
      // Nothing went out: free the claim, and the next pass tries again.
      // Paying someone who can no longer take USDC: it goes to the wallet that sent it.
      const back = other && [false, 'missing'].includes((await takesUsdc(ctx, n, to)) as boolean | string)
      const up = await ctx.db.query(`update bridge_in_orders set credit_tx = null, paid_back = paid_back or $3, error = $2, updated_at = now() where id = $1 returning *`, [o.id, `Crediting failed, retrying: ${msg}`, back])
      return up.rows[0]
    }
    ctx.log.error({ order: o.id, err: msg }, 'bridge-in credit outcome unknown: healTick checks the chain')
    const up = await ctx.db.query(`update bridge_in_orders set status = 'requires_attention', error = $2, updated_at = now() where id = $1 returning *`, [o.id, `The USDC arrived, but paying it on had an unknown outcome (${msg}). Klyro is checking; nothing will be paid twice.`])
    return up.rows[0]
  }
}

interface OcStatus {
  status: string
  swapDetails?: { originChainTxHashes?: { hash: string }[]; destinationChainTxHashes?: { hash: string }[]; refundReason?: string }
}

/** 1Click's contract on Stellar, which pays out every swap. */
const BRIDGE_PAYER = 'CCLWL5NYSV2WJQ3VBU44AMDHEVKEPA45N2QP2LL62O3JVKPGWWAQUVAG'
const EARLY = 'bridge-in:early'

const statusOf = (ctx: Ctx, o: Record<string, any>) => oc<OcStatus>(ctx, `/v0/status?depositAddress=${encodeURIComponent(o.deposit_address)}${o.deposit_memo ? `&depositMemo=${encodeURIComponent(o.deposit_memo)}` : ''}`)

/** Could `units` be this order's delivery? With no set amount, anything could. */
const fits = (o: Record<string, any>, units: bigint) => !!o.flexible || (units >= BigInt(o.min_amount_out) && units * 100n <= BigInt(o.amount_out) * 103n)

/**
 * The delivery of an order 1Click is still working on, found on Stellar: the hash of the one payment from the bridge that
 * no order has claimed and that fits this order and no other. Null whenever there is any doubt.
 */
async function landed(ctx: Ctx, n: StellarDeployment, o: Record<string, any>): Promise<string | null> {
  if (o.flexible) return null
  const r = await ctx.fetch(`${HORIZON[n.name as 'mainnet' | 'testnet']}/accounts/${n.paymaster.publicKey()}/payments?order=desc&limit=100`, { signal: AbortSignal.timeout(10_000) })
  if (!r.ok) return null
  type Change = { from?: string; to?: string; amount: string; asset_code?: string; asset_issuer?: string }
  const j = (await r.json()) as { _embedded: { records: { transaction_hash: string; transaction_successful?: boolean; created_at: string; asset_balance_changes?: Change[] }[] } }
  const me = n.paymaster.publicKey()
  const issuer = USDC_ISSUER[n.name as 'mainnet' | 'testnet']
  const found = j._embedded.records.flatMap((p) =>
    p.transaction_successful !== false && Date.parse(p.created_at) > new Date(o.created_at).getTime()
      ? (p.asset_balance_changes ?? []).filter((c) => c.from === BRIDGE_PAYER && c.to === me && c.asset_code === 'USDC' && c.asset_issuer === issuer).map((c) => ({ hash: p.transaction_hash, units: toBase(c.amount, 7) }))
      : [],
  )
  if (!found.length) return null
  const { rows: used } = await ctx.db.query<{ dest_tx: string }>('select dest_tx from bridge_in_orders where dest_tx = any($1)', [found.map((f) => f.hash)])
  const free = found.filter((f) => !used.some((u) => u.dest_tx === f.hash) && fits(o, f.units))
  if (free.length !== 1) return null
  const { hash, units } = free[0]
  // The bridge also pays this account for other things: refunds of what Klyro sent, treasury moves, moves from Starknet.
  const back = await ctx.db.query(
    `select 1 from bridge_orders where coalesce(origin_chain, 'stellar') = 'stellar' and asset = 'USDC' and deposit_tx is not null and status <> 'success' and created_at > now() - interval '4 days'
     union all select 1 from treasury_moves where kind <> 'deposit' and created_at > now() - interval '4 days' and (to_chain = 'stellar' or (from_chain = 'stellar' and status <> 'done'))
     union all select 1 from wallet_moves where created_at > now() - interval '4 days' limit 1`,
  )
  if (back.rowCount) return null
  const { rows: others } = await ctx.db.query(`select * from bridge_in_orders where id <> $1 and status in ('awaiting_deposit', 'deposited', 'processing', 'incomplete', 'expired') and created_at > now() - interval '4 days'`, [o.id])
  const rivals = others.filter((x) => fits(x, units))
  if (rivals.length > 10) return null
  // Another order that fits only rules itself out if 1Click says, now, that nobody has paid it.
  for (const x of rivals) if ((await statusOf(ctx, x)).status !== 'PENDING_DEPOSIT') return null
  return hash
}

/** Orders paid early, checked against the delivery 1Click names in the end. A mismatch means someone else's money was used. */
async function auditEarly(ctx: Ctx) {
  for (const [id, hash] of Object.entries(await ctx.redis.hgetall(EARLY))) {
    const o = (await ctx.db.query('select * from bridge_in_orders where id = $1', [id])).rows[0]
    const s = o ? await statusOf(ctx, o).catch(() => null) : null
    if (o && !s) continue
    const named = s?.swapDetails?.destinationChainTxHashes?.map((d) => d.hash) ?? []
    if (o && !['REFUNDED', 'FAILED'].includes(s!.status) && !named.length && Date.now() - new Date(o.updated_at).getTime() < 86_400_000) continue
    if (o && !named.includes(hash)) ctx.log.error({ order: id, paidFrom: hash, named, status: s!.status }, 'bridge-in: an order was paid early from a delivery 1Click does not name: check it by hand')
    await ctx.redis.hdel(EARLY, id)
  }
}

const notice = (ctx: Ctx, o: Record<string, any>, hash: string) =>
  oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash: hash, depositAddress: o.deposit_address, ...(o.deposit_memo ? { memo: o.deposit_memo } : {}) } })

/** The same for Bitcoin, for the order the wallet names. The order moves on when 1Click sees the payment confirm. Never throws. */
export async function btcDepositSent(ctx: Ctx, wallet: string, orderId: string, txid: string) {
  try {
    const { rows } = await ctx.db.query(`select * from bridge_in_orders where id = $1 and address = $2 and origin_chain = 'btc' and status = 'awaiting_deposit'`, [orderId, wallet])
    if (rows[0]) await notice(ctx, rows[0], txid)
  } catch (e) {
    ctx.log.warn({ tx: txid, err: (e as Error).message }, 'bridge deposit notice failed; 1Click also watches the chain')
  }
}

/**
 * The wallet has just paid a deposit address from an EVM network: tells 1Click which transaction it was, so it does not
 * have to find it, and moves the order on. Never throws: 1Click watches the chain as well.
 */
export async function depositSent(ctx: Ctx, d: { to: string; symbol: string; amount: string; hash: string }) {
  try {
    const { rows } = await ctx.db.query(`select * from bridge_in_orders where lower(deposit_address) = lower($1) and origin_symbol = $2 and status = 'awaiting_deposit'`, [d.to, d.symbol])
    const o = rows[0]
    if (!o) return
    await notice(ctx, o, d.hash)
    if (toBase(d.amount, o.origin_decimals) >= toBase(o.amount_in, o.origin_decimals)) await ctx.db.query(`update bridge_in_orders set status = 'deposited', origin_tx = $2, updated_at = now() where id = $1 and status = 'awaiting_deposit'`, [o.id, d.hash])
  } catch (e) {
    ctx.log.warn({ tx: d.hash, err: (e as Error).message }, 'bridge deposit notice failed; 1Click also watches the chain')
  }
}

/** Moves an order on from 1Click's view, verifies the delivery on Stellar, and credits it. */
export async function refreshIn(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  const n = stellarNet(ctx)
  if (!n || ['credited', 'refunded', 'failed', 'expired', 'requires_attention'].includes(o.status)) return o
  if (o.status === 'received') return credit(ctx, n, o)
  const s = await statusOf(ctx, o)
  const originTx = s.swapDetails?.originChainTxHashes?.[0]?.hash ?? null
  const early = s.status === 'PROCESSING' ? await landed(ctx, n, o).catch(() => null) : null
  if (s.status === 'SUCCESS' || early) {
    const destTx = early ?? s.swapDetails?.destinationChainTxHashes?.[0]?.hash
    if (!destTx) return o // 1Click names the transaction shortly after
    const got = await receivedIn(ctx, n, destTx)
    if (got <= 0n) {
      await ctx.db.query(`update bridge_in_orders set error = $2, updated_at = now() where id = $1`, [o.id, 'The bridge reports delivery; waiting to see the USDC on Stellar.'])
      return o
    }
    if (early) await ctx.redis.hset(EARLY, o.id, early)
    try {
      const up = await ctx.db.query(`update bridge_in_orders set status = 'received', dest_tx = $2, received_units = $3, origin_tx = coalesce($4, origin_tx), error = null, updated_at = now() where id = $1 and status not in ('received', 'credited') returning *`, [o.id, destTx, got.toString(), originTx])
      return up.rows[0] ? credit(ctx, n, up.rows[0]) : o
    } catch {
      if (early) return o // Another order took it first: wait for 1Click to name this one's.
      // That delivery already backs another order: never pay it twice.
      const up = await ctx.db.query(`update bridge_in_orders set status = 'requires_attention', error = $2, updated_at = now() where id = $1 returning *`, [o.id, 'The bridge named a delivery that another order already used. A person must check it.'])
      return up.rows[0]
    }
  }
  let next: Status = FROM_1CLICK[s.status] ?? o.status
  // 1Click can briefly say "pending" after it has seen the deposit: never move back.
  if (next === 'awaiting_deposit' && o.status !== 'awaiting_deposit') next = o.status
  if (next === 'awaiting_deposit' && Date.now() > new Date(o.deadline).getTime() + GRACE_MS) next = 'expired'
  if (next === o.status && (!originTx || originTx === o.origin_tx)) return o
  const error = s.status === 'REFUNDED' ? `Refunded by the bridge to ${o.refund_to}${s.swapDetails?.refundReason ? `: ${s.swapDetails.refundReason}` : ''}.` : s.status === 'INCOMPLETE_DEPOSIT' ? `Less than ${o.flexible ? 'the minimum of ' : ''}${o.amount_in} ${o.origin_symbol} arrived. Send the rest, or the bridge refunds it to ${o.refund_to}.` : s.status === 'FAILED' ? 'The swap failed. The bridge refunds the deposit to your refund address.' : null
  const { rows } = await ctx.db.query(`update bridge_in_orders set status = $2, origin_tx = coalesce($3, origin_tx), error = coalesce($4, error), updated_at = now() where id = $1 returning *`, [o.id, next, originTx, error])
  if (next === 'refunded' && o.status !== 'refunded') void tellLanded(ctx, o.address, { id: o.id, title: 'A swap did not finish', body: `Your ${o.origin_symbol} went back to where it came from.` })
  return rows[0] ?? o
}

/** Follows open orders (worker). */
export async function bridgeInTick(ctx: Ctx) {
  if (bridgeOff(ctx)) return 0
  // Oldest check first, so every open order gets its turn.
  const { rows } = await ctx.db.query(
    `update bridge_in_orders set checked_at = now() where id in (select id from bridge_in_orders where status in ('awaiting_deposit', 'deposited', 'processing', 'incomplete', 'received') order by checked_at limit 25) returning *`,
  )
  for (const o of rows) await refreshIn(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bridge-in refresh failed'))
  await auditEarly(ctx).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'bridge-in early check failed'))
  return rows.length
}
