/**
 * Cashing out any coin on any network Klyro can swap from, to a Nigerian bank. The person pays one address, once:
 *
 *   1. openAny: the bank account is checked, and a receiving order (bridge-in.ts) gives a one-time address for the coin. The
 *      naira shown is an estimate.
 *   2. The coin becomes USDC at Klyro. `arrived` prices the naira at that moment's rate, and the USDC pays the bank payout
 *      (fundConverted) instead of being credited.
 *   3. From there it is an ordinary cash-out: cashout.ts follows it.
 *
 * When it can't be done: a swap that fails returns the coin to the refund address the order was opened with. Once the coin is
 * USDC, that USDC goes to the cash-out's `address`: the person's Klyro account, or the app's settlement address.
 * In the books the USDC is credited to that account and paid straight out of it again.
 */
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { assertRunning, checkSide } from '../connect/swaps'
import { fromUnits, toUnits } from './actions'
import { accountKey, screenPayout } from '../aml/screen'
import { bridgeOff, cleanAddress } from './bridge'
import { cashoutSources, priceIn, quoteIn, refreshIn, type CashoutCheck, type Source } from './bridge-in'
import { ACCT, banks, cashoutFee, dec, fundConverted, linq, tellOrder, verifyBank } from './cashout'
import { event } from './events'
import { stellarNet } from './net'
import { tellLanded } from './push'

type Row = Record<string, any>
const LEAST_NGN = 100n
/** USDC units (7 decimals) in a cent: Linq prices in cents. */
const CENT = 100_000n
/** The bridge can still deliver or refund this long after an order's deadline; the account number is kept until then. */
const KEEP_SECS = 26 * 3600
/** With no naira rate for this long after the USDC arrived, it goes back instead of waiting. */
const RATE_WAIT_MS = 30 * 60_000

export interface PayWith {
  chain: string
  asset: string
  amount: string
  refundTo: string
}

/** Every coin a cash-out can be paid with now, USDC on Stellar first: that one needs no swap. */
export async function cashoutCoins(ctx: Ctx) {
  const stellar = { chain: 'stellar', chainName: 'Stellar', asset: 'USDC', decimals: 7 }
  if (bridgeOff(ctx)) return [stellar]
  return [stellar, ...(await cashoutSources(ctx)).map((s) => ({ chain: s.chain, chainName: s.chainName, asset: s.symbol, decimals: s.decimals }))]
}

/** The coin to swap, or an error that says what can be used instead. */
async function source(ctx: Ctx, chain: string, asset: string): Promise<Source> {
  const all = bridgeOff(ctx) ? [] : await cashoutSources(ctx)
  const hit = all.find((s) => s.chain === chain && s.symbol === asset)
  if (hit) {
    await assertRunning(ctx, hit)
    return hit
  }
  const here = all.filter((s) => s.chain === chain).map((s) => s.symbol)
  if (chain === 'stellar') here.unshift('USDC')
  if (here.length) throw new ApiError(400, 'unsupported_asset', `${asset} on ${chain} can't be cashed out. On ${chain} you can use ${here.join(', ')}.`)
  throw new ApiError(400, 'unsupported_asset', `Klyro can't cash out from ${chain}. Supported chains: ${['stellar', ...[...new Set(all.map((s) => s.chain))].filter((c) => c !== 'stellar').sort()].join(', ')}.`)
}

async function rateNow(ctx: Ctx) {
  const { rate } = await linq<{ rate?: number }>(ctx, '/b2b/rate', { auth: false })
  if (typeof rate !== 'number' || rate < 100 || rate > 100_000) throw unavailable('The naira rate is not available right now.', 'cashout_unavailable')
  return rate
}

/**
 * What `usdc` units pay into a bank at `rate`: whole naira, the USDC that buys them in whole cents, and Klyro's fee, which takes
 * the part of a cent left over. The amount and the fee are always exactly `usdc`. Null when the fee would take all of it.
 */
export function priceNaira(ctx: Ctx, usdc: bigint, rate: number, leastFee: number) {
  if (usdc <= 0n) return null
  const fee = toUnits(cashoutFee(ctx, fromUnits(usdc), leastFee) ?? '0')
  const pays = ((usdc - fee) / CENT) * CENT
  if (pays <= 0n) return null
  return { ngn: (pays * BigInt(Math.floor(rate * 10_000))) / 100_000_000_000n, usdc: pays, fee: usdc - pays }
}

/** Refuses an amount whose naira would be under the least or over the most a payout can carry. */
const limits =
  (ctx: Ctx, rate: number, leastFee: number): CashoutCheck =>
  (expected, least) => {
    const [likely, worst] = [priceNaira(ctx, expected, rate, leastFee), priceNaira(ctx, least, rate, leastFee)]
    if (!likely || !worst || worst.ngn < LEAST_NGN) throw new ApiError(400, 'below_minimum', `Too small: a payout is at least ₦${LEAST_NGN} after fees.`)
    // Room for the price to improve on the way.
    if (likely.ngn * 103n > BigInt(ctx.cfg.LINQ_MAX_NGN) * 100n) throw new ApiError(400, 'payout_limit', `Too much for one payout: the most is ₦${ctx.cfg.LINQ_MAX_NGN.toLocaleString('en-US')}.`)
  }

function assertOn(ctx: Ctx) {
  const why = bridgeOff(ctx)
  if (why) throw unavailable(why, 'bridge_off')
}

/** What cashing out `from` would pay. Nothing is opened. `owner` is where USDC goes back to. */
export async function quoteAny(ctx: Ctx, owner: string, from: PayWith, leastFee: number) {
  const src = await source(ctx, from.chain, from.asset)
  assertOn(ctx)
  const refundTo = cleanAddress(from.refundTo)
  await checkSide(ctx, { chain: src.chain, asset: src.symbol }, refundTo, 'refundTo')
  const rate = await rateNow(ctx)
  let usdc = { expected: 0n, least: 0n }
  const check = limits(ctx, rate, leastFee)
  const { q } = await priceIn(ctx, owner, { sourceAsset: src.assetId, amount: from.amount, refundTo }, true, (expected, least) => {
    usdc = { expected, least }
    check(expected, least)
  }).catch(tooSmall)
  const [likely, worst] = [priceNaira(ctx, usdc.expected, rate, leastFee)!, priceNaira(ctx, usdc.least, rate, leastFee)!]
  return {
    from: { chain: src.chain, asset: src.symbol, amount: from.amount },
    expectedNgn: likely.ngn.toString(),
    minNgn: worst.ngn.toString(),
    rate: dec(rate, 2),
    amountUsdc: fromUnits(likely.usdc),
    /** Klyro's fees for the payout and for the swap. Both are already taken off the naira. */
    klyroFeeUsdc: fromUnits(likely.fee),
    swapFeeUsdc: fromUnits(BigInt(q.quote.amountOut) - usdc.expected),
    timeEstimateSecs: q.quote.timeEstimate ?? null,
  }
}

/** What `amount` USDC on Stellar pays, fee included. No swap, so the least is the same. */
export async function quoteUsdc(ctx: Ctx, amount: string) {
  if ((amount.split('.')[1] ?? '').length > 7) throw bad('USDC on Stellar has at most 7 decimals.')
  const rate = await rateNow(ctx)
  const usdc = toUnits(amount)
  const p = priceNaira(ctx, usdc, rate, 0)
  if (!p || p.ngn < LEAST_NGN) throw new ApiError(400, 'below_minimum', `Too small: a payout is at least ₦${LEAST_NGN} after fees.`)
  if (p.ngn > BigInt(ctx.cfg.LINQ_MAX_NGN)) throw new ApiError(400, 'payout_limit', `Too much for one payout: the most is ₦${ctx.cfg.LINQ_MAX_NGN.toLocaleString('en-US')}.`)
  return { from: { chain: 'stellar', asset: 'USDC', amount }, expectedNgn: p.ngn.toString(), minNgn: p.ngn.toString(), rate: dec(rate, 2), amountUsdc: fromUnits(p.usdc), klyroFeeUsdc: fromUnits(p.fee), swapFeeUsdc: '0', timeEstimateSecs: null }
}

/** The bridge's own minimum, under the code apps already know. */
const tooSmall = (e: unknown): never => {
  if (e instanceof ApiError && /below the bridge's minimum/.test(e.message)) throw new ApiError(400, 'below_minimum', e.message)
  throw e
}

/** Opens a cash-out paid with `from`. The amounts on it are estimates until the coin has been swapped. */
export async function openAny(
  ctx: Ctx,
  p: { bankCode: string; accountNumber: string; owner: string; from: PayWith; leastFee: number; app?: { id: string; customerRef?: string; metadata?: unknown; idempotencyKey: string } },
): Promise<{ order: Row; deposit: Row }> {
  const src = await source(ctx, p.from.chain, p.from.asset)
  assertOn(ctx)
  const n = stellarNet(ctx)!
  const refundTo = cleanAddress(p.from.refundTo)
  const bank = (await banks(ctx)).find((b) => b.code === p.bankCode)
  if (!bank) throw bad('Klyro cannot pay out to that bank.')
  await checkSide(ctx, { chain: src.chain, asset: src.symbol }, refundTo, 'refundTo')
  // The name on the account comes from the bank, never from the caller.
  const [accountName, rate] = await Promise.all([verifyBank(ctx, p.bankCode, p.accountNumber), rateNow(ctx)])
  await screenPayout(ctx, { address: p.owner, appId: p.app?.id, customerRef: p.app?.customerRef, bankCode: p.bankCode, accountNumber: p.accountNumber, accountName })
  let expected = 0n
  const check = limits(ctx, rate, p.leastFee)
  const opened = await quoteIn(ctx, p.owner, { sourceAsset: src.assetId, amount: p.from.amount, refundTo }, false, (likely, least) => {
    expected = likely
    check(likely, least)
  }).catch(tooSmall)
  const likely = priceNaira(ctx, expected, rate, p.leastFee)!
  const id = `cso_${randomToken(8)}`
  const deadline = new Date(opened.order.deadline)
  // Kept out of the database, and saved before the address is shown: without it the USDC could only go back.
  await ctx.redis.set(ACCT(id), p.accountNumber, 'EX', Math.max(0, Math.ceil((deadline.getTime() - Date.now()) / 1000)) + KEEP_SECS)
  const { rows } = await ctx.db.query(
    `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, fee_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, app_id, app_customer_ref, metadata, idempotency_key, bridge_in_id, from_chain, from_asset, from_amount, from_refund_to, account_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'',$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
     on conflict (app_id, idempotency_key) where app_id is not null and idempotency_key is not null do nothing returning *`,
    [id, p.owner, n.name, likely.ngn.toString(), fromUnits(likely.usdc), fromUnits(likely.fee), dec(rate, 2), p.bankCode, bank.name, p.accountNumber.slice(-4), accountName, deadline, p.app?.id ?? null, p.app?.customerRef ?? null, p.app?.metadata === undefined ? null : JSON.stringify(p.app.metadata), p.app?.idempotencyKey ?? null, opened.order.id, src.chain, src.symbol, opened.order.amount, refundTo, accountKey(ctx, p.bankCode, p.accountNumber)],
  )
  // The same key twice at once: the first stands, and this address is never shown.
  const order = rows[0] ?? (await ctx.db.query('select * from cashout_orders where app_id = $1 and idempotency_key = $2', [p.app!.id, p.app!.idempotencyKey])).rows[0]
  if (!rows[0]) await ctx.redis.del(ACCT(id)).catch(() => {})
  return { order, deposit: await depositOf(ctx, order) }
}

/** Where the coin is paid, and exactly how much. */
export async function depositOf(ctx: Ctx, o: Row) {
  const b = (await ctx.db.query('select * from bridge_in_orders where id = $1', [o.bridge_in_id])).rows[0] as Row
  return { chain: b.origin_chain as string, asset: b.origin_symbol as string, amount: b.amount_in as string, address: b.deposit_address as string, memo: (b.deposit_memo as string | null) ?? null, expiresAt: new Date(b.deadline).toISOString() }
}

/**
 * The USDC of a receiving order that pays for a cash-out is with Klyro (called from bridge-in.ts in place of crediting it). Prices
 * the naira and pays the bank payout, or, for a cash-out that was closed meanwhile, sends the USDC back. Null: no cash-out has it.
 */
export async function arrived(ctx: Ctx, b: Row): Promise<Row | null> {
  const c0 = (await ctx.db.query('select * from cashout_orders where bridge_in_id = $1', [b.id])).rows[0] as Row | undefined
  if (!c0) return null
  const received = BigInt(b.received_units)
  const taken = (received * BigInt(b.fee_bps)) / 10_000n + BigInt(b.flat_fee_units ?? '0')
  const fee = taken > received ? received : taken
  const rate = await rateNow(ctx).catch((e: unknown) => {
    // Tried again on the next pass; after a while the USDC goes back instead.
    if (Date.now() - new Date(b.updated_at).getTime() < RATE_WAIT_MS) throw e
    return null
  })
  const price = rate === null ? null : priceNaira(ctx, received - fee, rate, c0.app_id ? 0 : ctx.cfg.STELLAR_CASHOUT_FEE_MIN_USDC)
  const payable = !!price && price.ngn >= LEAST_NGN && price.ngn <= BigInt(ctx.cfg.LINQ_MAX_NGN)
  const done = await tx(ctx.db, async (c) => {
    // One transaction for both rows: the USDC belongs to the receiving order or to the cash-out, never to both.
    const up = (await c.query(`update bridge_in_orders set status = 'credited', credit_tx = dest_tx, fee_units = $2, error = null, updated_at = now() where id = $1 and status = 'received' and credit_tx is null returning *`, [b.id, fee.toString()])).rows[0]
    if (!up) return null
    const o = (await c.query('select * from cashout_orders where id = $1 for update', [c0.id])).rows[0] as Row
    if (o.status === 'awaiting_deposit' && payable)
      await c.query(`update cashout_orders set amount_ngn = $2, amount_usdc = $3, fee_usdc = $4, rate = $5, funded_at = now(), converting_at = coalesce(converting_at, now()), updated_at = now() where id = $1`, [o.id, price.ngn.toString(), fromUnits(price.usdc), price.fee > 0n ? fromUnits(price.fee) : null, dec(rate, 2)])
    else {
      const why = o.status !== 'awaiting_deposit' ? 'The coin arrived after this cash-out was closed.' : rate === null ? 'No naira rate was available.' : 'The amount that arrived cannot be paid out in one payout.'
      await c.query(`update cashout_orders set status = 'refunding', fee_usdc = null, refund_amount = $2, refund_tx = null, error = $3, updated_at = now() where id = $1`, [o.id, fromUnits(received - fee), `${why} The USDC it became is being returned.`])
    }
    return up as Row
  })
  if (done) await start(ctx, c0.id)
  return done ?? ((await ctx.db.query('select * from bridge_in_orders where id = $1', [b.id])).rows[0] as Row)
}

/** Pays out a priced cash-out and tells its owner. Never throws: the worker tries again. */
async function start(ctx: Ctx, id: string) {
  try {
    const r = await fundConverted(ctx, id)
    if (!r || r.order.app_id) return
    const o = r.order
    const ok = r.status === 'deposited'
    await event(ctx, { address: o.address, kind: 'cashout', title: ok ? `Cash-out started: ₦${o.amount_ngn} to ${o.bank_name} ••${o.account_last4}` : 'Cash-out could not start; refunded', detail: { orderId: o.id }, txHash: ok ? o.deposit_tx : null, status: ok ? 'confirmed' : 'failed' })
    await tellLanded(ctx, o.address, ok ? { id: o.id, title: 'Cash-out on its way', body: `₦${Number(o.amount_ngn).toLocaleString('en-US')} is going to ${o.bank_name} ••${o.account_last4}.` } : { id: o.id, title: 'Cash-out did not start', body: 'The USDC from your coin is being added to your balance.' })
  } catch (e) {
    ctx.log.warn({ order: id, err: (e as Error).message }, 'starting a converted cash-out failed; will retry')
  }
}

/** Keeps open cash-outs in step with their swaps, and starts any that were priced but not sent (worker). */
export async function convertTick(ctx: Ctx) {
  const ready = await ctx.db.query(`select id from cashout_orders where status = 'awaiting_deposit' and funded_at is not null and deposit_tx is null and updated_at < now() - interval '30 seconds' limit 20`)
  for (const o of ready.rows) await start(ctx, o.id)
  const { rows } = await ctx.db.query(
    `select c.id, b.status as swap, b.error as why from cashout_orders c join bridge_in_orders b on b.id = c.bridge_in_id
      where c.status = 'awaiting_deposit' and c.funded_at is null
        and (b.status in ('refunded', 'failed', 'expired') or (b.status = 'awaiting_deposit' and b.deadline < now() - interval '30 minutes')
             or (c.converting_at is null and b.status in ('deposited', 'processing', 'received')))
      order by c.created_at limit 50`,
  )
  for (const r of rows) {
    const moving = ['deposited', 'processing', 'received'].includes(r.swap)
    const up = moving
      ? await ctx.db.query(`update cashout_orders set converting_at = now(), updated_at = now() where id = $1 and status = 'awaiting_deposit' and converting_at is null returning *`, [r.id])
      : await ctx.db.query(`update cashout_orders set status = $2, error = $3, updated_at = now() where id = $1 and status = 'awaiting_deposit' and funded_at is null returning *`, [r.id, r.swap === 'refunded' || r.swap === 'failed' ? r.swap : 'expired', r.why ?? (r.swap === 'refunded' ? 'The swap could not finish. The coin went back to the refund address.' : r.swap === 'failed' ? 'The swap failed.' : 'Nothing was paid in time.')])
    if (up.rows[0]) await tellOrder(ctx, up.rows[0])
  }
}

/** Calls off a cash-out whose coin was not sent. The bridge can't be told, so it is asked first; a coin sent later comes back as USDC. */
export async function cancelAny(ctx: Ctx, o: Row): Promise<Row> {
  const no = () => new ApiError(409, 'not_cancellable', 'This cash-out can no longer be cancelled: the coin has been sent, or it is already closed.')
  if (o.status !== 'awaiting_deposit' || o.converting_at || o.funded_at) throw no()
  let b = (await ctx.db.query('select * from bridge_in_orders where id = $1', [o.bridge_in_id])).rows[0] as Row
  if (!bridgeOff(ctx)) b = await refreshIn(ctx, b)
  if (!['awaiting_deposit', 'expired'].includes(b.status)) throw no()
  const { rows } = await ctx.db.query(`update cashout_orders set status = 'expired', error = 'Cancelled. Do not pay the address: a coin sent there comes back as USDC.', updated_at = now() where id = $1 and status = 'awaiting_deposit' and converting_at is null and funded_at is null returning *`, [o.id])
  if (!rows[0]) throw no()
  return rows[0]
}
