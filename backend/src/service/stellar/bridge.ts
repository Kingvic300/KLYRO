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
import { tellLanded } from './push'
import { tx } from '../../data/db'
import { neverPaid, track } from './payouts'
import type { Ctx } from '../../configuration/context'
import { ApiError, unavailable } from '../../exception/errors'
import { paymasterTransfer } from './core'
import { refundToWallet } from './deposits'
import { fromUnits, muxed, toUnits } from './actions'
import { stellarNet, tokens, type StellarDeployment } from './net'
import { EXTRA_FORMATS } from '../../gateway/chains'
import { usdPrice } from '../../gateway/market'
import { randomToken } from '../../utils/encoding'

/** Chains people can bridge to, and how a recipient address looks on each. */
const EVM = /^0x[0-9a-fA-F]{40}$/
/**
 * A pasted address, without what copying adds: invisible characters (zero-width, BOM, no-break space),
 * whitespace, and quotes, backticks, brackets or sentence punctuation around it. A leading '-' stays (TON raw form).
 */
export const cleanAddress = (s: string) =>
  s
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00A0\s]/g, '')
    .replace(/^[`'"“”‘’(<[{]+/, '')
    .replace(/[`'"“”‘’)>\]}.,;:!?]+$/, '')

/** 1Click's chain IDs Klyro bridges with, and how an address looks on each (with checksums for Bitcoin and Tron). */
export const CHAINS: Record<string, { name: string; address: { test(a: string): boolean } }> = {
  btc: { name: 'Bitcoin', address: { test: EXTRA_FORMATS.bitcoin } },
  eth: { name: 'Ethereum', address: EVM },
  base: { name: 'Base', address: EVM },
  monad: { name: 'Monad', address: EVM },
  arb: { name: 'Arbitrum', address: EVM },
  op: { name: 'Optimism', address: EVM },
  pol: { name: 'Polygon', address: EVM },
  bsc: { name: 'BNB Chain', address: EVM },
  avax: { name: 'Avalanche', address: EVM },
  tron: { name: 'Tron', address: { test: EXTRA_FORMATS.tron } },
  sol: { name: 'Solana', address: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ },
  ton: { name: 'TON', address: /^(?:[EUk0]Q[A-Za-z0-9_-]{46}|-?[01]:[0-9a-fA-F]{64})$/ },
  aptos: { name: 'Aptos', address: /^0x[0-9a-fA-F]{1,64}$/ },
  sui: { name: 'Sui', address: /^0x[0-9a-fA-F]{64}$/ },
  starknet: { name: 'Starknet', address: /^0x[0-9a-fA-F]{1,64}$/ },
}
/** Klyro's fee on a bridge of `amount` (decimal string), as a decimal string; null when it rounds to nothing. */
export function bridgeFee(ctx: Ctx, amount: string, flatUnits = 0n): string | null {
  const units = (toUnits(amount) * BigInt(ctx.cfg.STELLAR_BRIDGE_FEE_BPS)) / 10_000n + flatUnits
  return units > 0n ? fromUnits(units) : null
}

/** Klyro's flat cross-chain fee in `asset` (7-decimal units): USDC as set, XLM at the live price. */
export async function flatFeeIn(ctx: Ctx, asset: 'USDC' | 'XLM'): Promise<bigint> {
  const usd = ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC
  if (!usd) return 0n
  if (asset === 'USDC') return BigInt(Math.round(usd * 1e6)) * 10n
  const xlm = await usdPrice(ctx, 'stellar')
  if (!xlm) throw unavailable('No XLM price right now, so the fee cannot be quoted. Try USDC, or try again shortly.', 'price_unavailable')
  return BigInt(Math.ceil((usd / xlm) * 1e7))
}

const SYMBOLS = new Set(['USDC', 'USDT', 'BTC', 'ETH', 'SOL', 'SUI', 'STRK', 'MON'])

interface OcToken {
  contractAddress?: string
  assetId: string
  blockchain: string
  symbol: string
  decimals: number
  price?: number
}
export interface Destination {
  /** Solana only: the token mint, so the app can check what it would sell for. */
  mint?: string
  /** The token's contract: Optimism has two called USDT, and a Klyro wallet shows only one. */
  token?: string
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

/** "try at least 36406022" is in the paid token's smallest units: say it as 3.6406022 USDC. */
function minInUnits(msg: string, unit?: { decimals: number; symbol: string }) {
  const m = /try at least (\d+)/i.exec(msg)
  if (!m) return msg
  // With no unit to say it in, a raw number means nothing to a person: keep it for callers to read, say it plainly.
  if (!unit) return `That amount is below the bridge's minimum (at least ${m[1]} in the smallest units). Try a larger amount.`
  const v = BigInt(m[1])
  const base = 10n ** BigInt(unit.decimals)
  const frac = (v % base).toString().padStart(unit.decimals, '0').replace(/0+$/, '')
  // Rounded up to 4 places so what is shown is always enough.
  const n = Number(`${v / base}${frac ? '.' + frac : ''}`)
  const up = Math.ceil(n * 1e4) / 1e4
  return msg.replace(m[0], `try at least ${up} ${unit.symbol}`)
}

export async function oc<T>(ctx: Ctx, path: string, init?: { method?: string; body?: unknown; unit?: { decimals: number; symbol: string } }): Promise<T> {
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
    throw new ApiError(r.status >= 500 || !j ? 503 : 422, 'bridge_refused', `The bridge refused this: ${minInUnits(msg, init?.unit)}`)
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

/** SOL itself has no mint in 1Click's list: its wrapped mint is what pools trade. */
function solanaMint(t: OcToken) {
  if (t.blockchain !== 'sol') return {}
  const mint = t.contractAddress ?? (t.symbol === 'SOL' ? 'So11111111111111111111111111111111111111112' : undefined)
  return mint ? { mint } : {}
}

/** 1Click's IDs for Stellar XLM and USDC, and every destination Klyro offers. */
export async function catalog(ctx: Ctx) {
  const list = await ocTokens(ctx)
  const origin: Record<'XLM' | 'USDC', string | null> = { XLM: null, USDC: null }
  for (const t of list) if (t.blockchain === 'stellar' && (t.symbol === 'XLM' || t.symbol === 'USDC')) origin[t.symbol] = t.assetId
  const destinations: Destination[] = list
    // BTC only on Bitcoin itself: wrapped BTC elsewhere is a different token.
    .filter((t) => t.blockchain in CHAINS && SYMBOLS.has(t.symbol) && (t.symbol !== 'BTC' || t.blockchain === 'btc'))
    .map((t) => ({ assetId: t.assetId, chain: t.blockchain, chainName: CHAINS[t.blockchain].name, symbol: t.symbol, decimals: t.decimals, ...(t.contractAddress ? { token: t.contractAddress } : {}), ...solanaMint(t) }))
    .sort((a, b) => a.chainName.localeCompare(b.chainName) || a.symbol.localeCompare(b.symbol))
  return { origin, destinations, all: list }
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
    from: (o.origin_chain ?? 'stellar') as 'stellar' | 'sui' | 'starknet',
    refund: o.refund_amount ? { amount: fmt(String(o.refund_amount), o.origin_decimals ?? 7), tx: o.refund_tx } : null,
    error: o.error,
    deadline: o.deadline,
    createdAt: o.created_at,
  }
}

interface OcStatus {
  status: string
  swapDetails?: { destinationChainTxHashes?: { hash: string }[]; refundedAmount?: string; refundReason?: string; amountOut?: string | null }
}

/** Reads 1Click's view of an order and moves it on; pays back a refunded bridge. Returns the row. */
export async function refresh(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  // 1Click can say SUCCESS before it names the delivery transaction. Without it the arrival can't be checked
  // and a purchase never completes, so keep asking for it.
  if (o.status === 'success' && !o.dest_tx) {
    const s = await oc<OcStatus>(ctx, `/v0/status?depositAddress=${encodeURIComponent(o.deposit_address)}${o.deposit_memo ? `&depositMemo=${encodeURIComponent(o.deposit_memo)}` : ''}`)
    const destTx = s.swapDetails?.destinationChainTxHashes?.[0]?.hash ?? null
    if (!destTx) return o
    const { rows } = await ctx.db.query(`update bridge_orders set dest_tx = $2, updated_at = now() where id = $1 and dest_tx is null returning *`, [o.id, destTx])
    return rows[0] ?? o
  }
  if (FINAL.has(o.status)) return o
  if (o.status === 'awaiting_deposit' && new Date(o.deadline) < new Date()) {
    const { rows } = await ctx.db.query(`update bridge_orders set status = 'expired', updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [o.id])
    return rows[0] ?? o
  }
  if (o.status !== 'refunding') {
    const s = await oc<OcStatus>(ctx, `/v0/status?depositAddress=${encodeURIComponent(o.deposit_address)}${o.deposit_memo ? `&depositMemo=${encodeURIComponent(o.deposit_memo)}` : ''}`)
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
    // A Connect app's order: the app is told by webhook, and its owner's phone is left alone.
    const own = !!rows[0] && !(await ctx.db.query('select 1 from onramp_orders where bridge_id = $1 and app_id is not null', [o.id])).rowCount
    // What really arrived, in place of the quote. Connect apps are promised the quoted figure as `expectedAmount`, so theirs stays.
    const got = s.swapDetails?.amountOut
    if (own && next === 'success' && got && /^[1-9]\d{0,38}$/.test(got)) {
      const real = await ctx.db.query('update bridge_orders set amount_out = $2 where id = $1 returning *', [o.id, got])
      o = real.rows[0] ?? o
    }
    if (own && next === 'success') void tellLanded(ctx, o.address, { id: o.id, title: `Your ${o.dest_symbol} landed`, body: `${o.amount_in} ${o.asset} arrived as ${o.dest_symbol} on ${CHAINS[o.dest_chain]?.name ?? o.dest_chain}.` })
    if (own && next === 'refunding') void tellLanded(ctx, o.address, { id: o.id, title: 'A swap did not finish', body: `Your ${o.asset} is coming back.` })
  }
  if (o.status === 'refunding') return o.origin_chain && o.origin_chain !== 'stellar' ? refundedAtOrigin(ctx, o) : payBack(ctx, o)
  return o
}

/** Paid from the wallet's Sui or Starknet account: 1Click refunded that account itself, so Klyro only records it. */
async function refundedAtOrigin(ctx: Ctx, o: Record<string, any>) {
  const { rows } = await ctx.db.query(`update bridge_orders set status = 'refunded', updated_at = now() where id = $1 and status = 'refunding' returning *`, [o.id])
  return rows[0] ?? o
}

/** 1Click returned the funds to Klyro's refund account; send them on to the user, once. */
async function payBack(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)
  if (!n || !o.refund_amount || BigInt(o.refund_amount) <= 0n) return o
  // Claim the refund first so two workers can never pay it twice.
  const { rows, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query(`update bridge_orders set refund_tx = 'sending', updated_at = now() where id = $1 and status = 'refunding' and refund_tx is null returning *`, [o.id])
    return { rows: r.rows, signed: r.rows[0] ? await track(ctx, `bridge-refund:${o.id}`, c) : undefined }
  })
  if (!rows[0]) return o
  const sac = tokens(n)[o.asset as 'XLM' | 'USDC'].contract
  try {
    // Klyro's fee goes back with the bridge's refund.
    const back = BigInt(o.refund_amount) + (o.fee ? toUnits(o.fee) : 0n)
    const sent = await refundToWallet(ctx, n, sac, o.address, back, signed)
    const done = await ctx.db.query(`update bridge_orders set status = 'refunded', refund_amount = $3, refund_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash, back.toString()])
    return done.rows[0]
  } catch (e) {
    // Leave it claimed: healTick asks the chain what happened.
    const done = await ctx.db.query(`update bridge_orders set error = $2, updated_at = now() where id = $1 returning *`, [o.id, `refund to the user failed: ${(e as Error).message.slice(0, 200)}`])
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'bridge refund failed')
    return done.rows[0]
  }
}

/**
 * How long an Intents swap really takes. The bridge's own estimate is only its trading step (24 to 29 s for USDC on Stellar to MON,
 * as it says); three real ones took 139 to 152 s, the rest being its wait for the deposit and its payout. Bitcoin waits for blocks.
 */
export const likelySecs = (estimate: number | undefined | null, from: string, to: string) => Math.max((estimate ?? 30) + 120, from === 'btc' || to === 'btc' ? 2400 : 0)

/** What to swap from a Klyro account, and where it goes. */
export interface OutAsk {
  /** Whose order it is, and who is paid back. */
  address: string
  asset: 'USDC' | 'XLM'
  amount: string
  dest: { assetId: string; chain: string; symbol: string; decimals: number }
  recipient: string
  slippageBps?: number
  appId?: string
}

/**
 * Opens an order paid from a Klyro account: a deposit address at the bridge, and a payment request for the amount and Klyro's fee.
 * The person pays Klyro, tied to this order; Klyro then pays the bridge (fundBridge).
 */
export async function openOut(ctx: Ctx, n: StellarDeployment, i: OutAsk) {
  const originAsset = (await catalog(ctx)).origin[i.asset]
  if (!originAsset) throw unavailable(`The bridge does not offer ${i.asset} on Stellar right now.`, 'bridge_unavailable')
  const { quote: q } = await oc<{ quote: { amountOut: string; minAmountOut: string; depositAddress?: string; depositMemo?: string; deadline?: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
    unit: { decimals: 7, symbol: i.asset },
    method: 'POST',
    body: {
      dry: false,
      depositMode: 'MEMO',
      swapType: 'EXACT_INPUT',
      slippageTolerance: i.slippageBps ?? 100,
      originAsset,
      depositType: 'ORIGIN_CHAIN',
      destinationAsset: i.dest.assetId,
      amount: toUnits(i.amount).toString(),
      refundTo: refundTo(ctx, n),
      refundType: 'ORIGIN_CHAIN',
      recipient: i.recipient,
      recipientType: 'DESTINATION_CHAIN',
      deadline: new Date(Date.now() + 3600_000).toISOString(),
      referral: 'klyro',
    },
  })
  const { depositAddress, depositMemo } = q
  if (!depositAddress || !depositMemo || !/^G[A-Z2-7]{55}$/.test(depositAddress)) throw unavailable('The bridge gave a deposit address Klyro cannot pay.', 'bridge_unavailable')
  let payTo: string
  try {
    payTo = muxed(depositAddress, depositMemo)
  } catch {
    throw unavailable('The bridge asked for a text memo, which a Klyro account cannot send.', 'bridge_unavailable')
  }
  const fee = bridgeFee(ctx, i.amount, await flatFeeIn(ctx, i.asset))
  const total = fromUnits(toUnits(i.amount) + (fee ? toUnits(fee) : 0n))
  const [id, requestId, deadline] = [`brg_${randomToken(8)}`, randomToken(9), q.deadline ?? new Date(Date.now() + 3600_000).toISOString()]
  const row = await tx(ctx.db, async (c) => {
    await c.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,$4,$5,$6,$7)`, [requestId, n.name, n.paymaster.publicKey(), i.asset, total, `Klyro bridge ${id}`, deadline])
    return (
      await c.query(
        `insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline, fee, request_id, via_app_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) returning *`,
        [id, i.address, n.name, i.asset, i.amount, i.dest.assetId, i.dest.chain, i.dest.symbol, i.recipient, depositAddress, depositMemo, payTo, q.amountOut, q.minAmountOut, i.dest.decimals, deadline, fee, requestId, i.appId ?? null],
      )
    ).rows[0] as Record<string, any>
  })
  return { row, fee, total, requestId, timeEstimateSecs: q.timeEstimate ?? null }
}

/**
 * Pays the bridge once the user has paid Klyro (a bridge's payment request): the order's amount from
 * the paymaster to the bridge's deposit address. Klyro's fee stays. If it fails, the user gets
 * everything back. Returns null when the request is not a bridge. An app's order belongs to whoever paid it,
 * so that a refund reaches them.
 */
export async function fundBridge(ctx: Ctx, requestId: string, payer: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  const { rows, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query(`update bridge_orders set deposit_tx = 'sending', address = case when via_app_id is null then address else $2 end, updated_at = now() where request_id = $1 and status = 'awaiting_deposit' and deposit_tx is null returning *`, [requestId, payer])
    return { rows: r.rows, signed: r.rows[0] ? await track(ctx, `bridge-deposit:${r.rows[0].id}`, c) : undefined }
  })
  const o = rows[0]
  if (!o) return null
  const sac = tokens(n)[o.asset as 'XLM' | 'USDC'].contract
  try {
    const sent = await paymasterTransfer(n, sac, o.pay_to, toUnits(o.amount_in), signed)
    await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash: sent.hash, depositAddress: o.deposit_address, memo: o.deposit_memo } }).catch((e) =>
      ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bridge deposit notice failed; 1Click also watches the chain'),
    )
    const up = await ctx.db.query(`update bridge_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    return { status: 'deposited' as const, order: up.rows[0] }
  } catch (e) {
    if (!(await neverPaid(ctx, `bridge-deposit:${o.id}`))) {
      // It may have reached the bridge, so no refund yet: healTick finds out.
      ctx.log.warn({ order: o.id, err: (e as Error).message }, 'paying the bridge has an unknown outcome')
      return { status: 'deposited' as const, order: o }
    }
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'paying the bridge failed; paying the user back')
    const total = toUnits(o.amount_in) + (o.fee ? toUnits(o.fee) : 0n)
    const back = await refundToWallet(ctx, n, sac, payer, total).catch(() => null)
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
    `select * from bridge_orders where status in ('deposited', 'processing', 'incomplete') or (status = 'refunding' and refund_tx is null) or (status = 'awaiting_deposit' and deadline < now())
       or (status = 'success' and dest_tx is null and updated_at > now() - interval '7 days') order by updated_at limit 20`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bridge refresh failed'))
}

