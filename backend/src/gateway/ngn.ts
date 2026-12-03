/**
 * Naira rails (onramp, offramp, bills) — provider-agnostic order infrastructure.
 *
 * STATUS: DISABLED. Linq's API documentation could not be obtained or verified, and Solana USDC
 * settlement through Linq is unconfirmed (public reports indicate XLM, not USDC, liquidity).
 * No Linq HTTP adapter exists: nothing here can reach Linq or move money. The only adapter is
 * FixtureLinqAdapter, synthetic data for contract tests, which config cannot select.
 *
 * Guards, in order: network must be mainnet (mainnet_only); LINQ_ENABLED must be set AND a real
 * adapter must be configured (not_configured). A client header alone can never enable a rail.
 *
 * Privacy: NIN, BVN and bank account numbers are passed to the provider and never stored or logged.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { associatedTokenAddress } from '@klyro/sdk/protocol'
import type { Ctx } from '../configuration/context'
import { tx } from '../data/db'
import { sha256 } from '../utils/encoding'
import { ApiError, bad } from '../exception/errors'

export interface LinqAdapter {
  readonly name: string
  createCustomer(c: { ref: string; firstName: string; lastName: string; email: string; phone: string }): Promise<{ customerRef: string }>
  verifyNin(customerRef: string, nin: string): Promise<{ verified: boolean }>
  /** Fee and limits are kobo integer strings. Limits apply to the naira value before the fee. */
  rate(kind: 'onramp' | 'offramp'): Promise<{ ngnPerUsdc: string; quoteRef: string; expiresInSec: number; feeKobo: string; minNgnKobo: string; maxNgnKobo: string }>
  verifyBank(bankCode: string, accountNumber: string): Promise<{ accountName: string }>
  createOrder(o: { kind: 'onramp' | 'offramp' | 'bill'; ourRef: string; customerRef: string; amountNgnKobo: bigint; amountUsdc: bigint; settlementAddress?: string; bank?: { bankCode: string; accountNumber: string }; productId?: string; quoteRef?: string }): Promise<{ orderId: string; status: string; payIn?: Record<string, string> }>
  getOrder(ref: { ourRef: string; orderId?: string }): Promise<{ orderId: string; status: string; amountUsdc?: string } | null>
}

/** Synthetic fixture for contract tests ONLY. Labelled as such in every response. */
export class FixtureLinqAdapter implements LinqAdapter {
  readonly name = 'fixture (synthetic, no money moves)'
  orders = new Map<string, { orderId: string; status: string; amountUsdc: string }>()
  async createCustomer(c: { ref: string }) {
    return { customerRef: `fx_${c.ref}` }
  }
  async verifyNin(_ref: string, nin: string) {
    return { verified: /^\d{11}$/.test(nin) }
  }
  async rate() {
    return { ngnPerUsdc: '1500.00', quoteRef: `fxq_${randomUUID().slice(0, 8)}`, expiresInSec: 300, feeKobo: '0', minNgnKobo: '100000', maxNgnKobo: '200000000' }
  }
  async verifyBank(_b: string, n: string) {
    if (!/^\d{10}$/.test(n)) throw new ApiError(400, 'invalid_request', 'Account numbers are 10 digits.')
    return { accountName: 'FIXTURE ACCOUNT HOLDER' }
  }
  async createOrder(o: { ourRef: string; amountUsdc: bigint }) {
    const r = { orderId: `fxo_${o.ourRef}`, status: 'awaiting_payment', amountUsdc: o.amountUsdc.toString() }
    this.orders.set(o.ourRef, r)
    return { orderId: r.orderId, status: r.status, payIn: { bankName: 'FIXTURE BANK', accountNumber: '0000000000', note: 'synthetic' } }
  }
  async getOrder(ref: { ourRef: string }) {
    return this.orders.get(ref.ourRef) ?? null
  }
}

/** Which adapter is live. Always null today: no verified Linq adapter exists. */
export function liveAdapter(_ctx: Ctx): LinqAdapter | null {
  return null
}

export function guard(ctx: Ctx, network: string, adapter: LinqAdapter | null) {
  if (network !== 'mainnet') throw new ApiError(400, 'mainnet_only', 'Naira rails only run on mainnet: Linq has no sandbox.')
  if (!ctx.cfg.LINQ_ENABLED || !adapter) throw new ApiError(503, 'not_configured', 'Naira rails are disabled on this deployment (no verified provider and no legal sign-off).')
}

const STATUS_ORDER = ['created', 'awaiting_payment', 'awaiting_deposit', 'processing', 'completed', 'failed', 'expired']
const terminal = (s: string) => ['completed', 'failed', 'expired'].includes(s)

export async function ensureCustomer(ctx: Ctx, a: LinqAdapter, accountId: number, p: { firstName: string; lastName: string; email: string; phone: string }) {
  const have = (await ctx.db.query('select customer_ref, nin_verified_at from ngn_customers where account_id = $1', [accountId])).rows[0]
  if (have) return { customerRef: have.customer_ref, verified: !!have.nin_verified_at, created: false }
  const r = await a.createCustomer({ ref: `k${accountId}`, ...p })
  await ctx.db.query('insert into ngn_customers (account_id, customer_ref) values ($1,$2) on conflict (account_id) do nothing', [accountId, r.customerRef])
  const row = (await ctx.db.query('select customer_ref from ngn_customers where account_id = $1', [accountId])).rows[0]
  return { customerRef: row.customer_ref, verified: false, created: true }
}

/** This account's customer record, without calling the provider. */
export async function customerStatus(ctx: Ctx, accountId: number) {
  const row = (await ctx.db.query('select nin_verified_at from ngn_customers where account_id = $1', [accountId])).rows[0]
  return { exists: !!row, verified: !!row?.nin_verified_at }
}

/** The NIN goes to the provider and nowhere else: not stored, not logged. */
export async function verifyNin(ctx: Ctx, a: LinqAdapter, accountId: number, nin: string) {
  if (!/^\d{11}$/.test(nin)) throw new ApiError(400, 'invalid_nin_format', 'A NIN is 11 digits.')
  const c = (await ctx.db.query('select customer_ref from ngn_customers where account_id = $1', [accountId])).rows[0]
  if (!c) throw new ApiError(404, 'customer_not_found', 'Create the customer first.')
  const r = await a.verifyNin(c.customer_ref, nin)
  if (r.verified) await ctx.db.query('update ngn_customers set nin_verified_at = now() where account_id = $1', [accountId])
  return { verified: r.verified }
}

const KOBO = /^\d{1,18}$/

/** The provider's rate, fee and limits, checked. Fee and limits in kobo. */
async function terms(a: LinqAdapter, kind: 'onramp' | 'offramp') {
  const r = await a.rate(kind)
  if (!/^\d+(\.\d{1,6})?$/.test(r.ngnPerUsdc) || ![r.feeKobo, r.minNgnKobo, r.maxNgnKobo].every((v) => KOBO.test(v))) throw new ApiError(502, 'provider_error', 'The provider returned an unusable rate.')
  const [i, f = ''] = r.ngnPerUsdc.split('.')
  return { ...r, rateMicro: BigInt(i) * 1_000_000n + BigInt(f.padEnd(6, '0')), fee: BigInt(r.feeKobo), min: BigInt(r.minNgnKobo), max: BigInt(r.maxNgnKobo) }
}

/** Indicative rate, fee and limits, without locking anything. */
export async function rate(a: LinqAdapter, kind: 'onramp' | 'offramp') {
  const t = await terms(a, kind)
  return { rate: t.ngnPerUsdc, feeNgnKobo: t.feeKobo, minNgnKobo: t.minNgnKobo, maxNgnKobo: t.maxNgnKobo }
}

/**
 * Locks a quote for a few minutes. amountUsdc is in base units (6 dp); NGN in kobo; no floats.
 * amountNgnKobo is the naira that moves: what the user pays for an onramp (value + fee) or
 * receives from an offramp (value - fee). Limits apply to the value before the fee.
 */
export async function quote(ctx: Ctx, a: LinqAdapter, accountId: number, kind: 'onramp' | 'offramp', amountUsdc: bigint) {
  if (amountUsdc <= 0n) throw bad('Amount must be above zero.')
  const t = await terms(a, kind)
  const value = (amountUsdc * t.rateMicro * 100n) / 1_000_000_000_000n
  if (value < t.min || value > t.max) throw bad(`Amounts must be between ₦${(t.min / 100n).toLocaleString()} and ₦${(t.max / 100n).toLocaleString()}.`, 'amount_out_of_range', { minNgnKobo: t.minNgnKobo, maxNgnKobo: t.maxNgnKobo })
  const moves = kind === 'onramp' ? value + t.fee : value - t.fee
  if (moves <= 0n) throw bad('The amount does not cover the fee.', 'amount_out_of_range', { minNgnKobo: t.minNgnKobo, maxNgnKobo: t.maxNgnKobo })
  const secs = Math.min(t.expiresInSec, 300)
  const id = randomUUID()
  await ctx.db.query(
    `insert into ngn_quotes (id, account_id, kind, rate_ngn_per_usdc, amount_ngn, amount_usdc, fee_ngn, provider_quote_ref, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9))`,
    [id, accountId, kind, t.ngnPerUsdc, moves.toString(), amountUsdc.toString(), t.fee.toString(), t.quoteRef, secs],
  )
  return { quoteId: id, rate: t.ngnPerUsdc, amountUsdc: amountUsdc.toString(), amountNgnKobo: moves.toString(), feeNgnKobo: t.feeKobo, minNgnKobo: t.minNgnKobo, maxNgnKobo: t.maxNgnKobo, expiresInSec: secs }
}

/**
 * Creates an order from a locked quote. Idempotent per (account, idempotencyKey). The onramp
 * settles ONLY to the vault's USDC token account, never to the smart-account (program) address.
 */
export async function createOrder(ctx: Ctx, a: LinqAdapter, o: { accountId: number; vault: string; usdcMint: string; kind: 'onramp' | 'offramp'; quoteId: string; idempotencyKey: string; bank?: { bankCode: string; accountNumber: string } }) {
  const reqHash = Buffer.from(sha256(JSON.stringify([o.kind, o.quoteId, o.bank?.bankCode ?? null, o.bank ? sha256(o.bank.accountNumber).toString() : null])))
  const prior = (await ctx.db.query('select * from ngn_orders where account_id = $1 and idempotency_key = $2', [o.accountId, o.idempotencyKey])).rows[0]
  if (prior) {
    if (!Buffer.from(prior.request_hash).equals(reqHash)) throw new ApiError(409, 'idempotency_conflict', 'This idempotencyKey was used for a different order.')
    return { replay: true, order: prior }
  }
  const customer = (await ctx.db.query('select customer_ref, nin_verified_at from ngn_customers where account_id = $1', [o.accountId])).rows[0]
  if (!customer?.nin_verified_at) throw new ApiError(400, 'customer_not_verified', 'Verify the NIN before ordering.')
  if (o.kind === 'offramp' && !o.bank) throw bad('Bank details are required for a cash-out.')
  const id = randomUUID()
  const ourRef = `KLY-${id.slice(0, 8).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`
  const settlement = o.kind === 'onramp' ? associatedTokenAddress(o.vault, o.usdcMint) : null
  const q = await tx(ctx.db, async (c) => {
    const quoteRow = (await c.query(`update ngn_quotes set used_at = now() where id = $1 and account_id = $2 and kind = $3 and used_at is null and expires_at > now() returning *`, [o.quoteId, o.accountId, o.kind])).rows[0]
    if (!quoteRow) throw new ApiError(400, 'rate_out_of_date', 'The quote expired or was already used. Get a new one.')
    await c.query(
      `insert into ngn_orders (id, account_id, kind, our_ref, idempotency_key, request_hash, quote_id, status, amount_ngn, amount_usdc, settlement_address) values ($1,$2,$3,$4,$5,$6,$7,'created',$8,$9,$10)`,
      [id, o.accountId, o.kind, ourRef, o.idempotencyKey, reqHash, o.quoteId, quoteRow.amount_ngn, quoteRow.amount_usdc, settlement],
    )
    return quoteRow
  })
  try {
    const r = await a.createOrder({ kind: o.kind, ourRef, customerRef: customer.customer_ref, amountNgnKobo: BigInt(q.amount_ngn), amountUsdc: BigInt(q.amount_usdc), settlementAddress: settlement ?? undefined, bank: o.bank, quoteRef: q.provider_quote_ref })
    await ctx.db.query(`update ngn_orders set linq_order_id = $2, status = $3, updated_at = now() where id = $1`, [id, r.orderId, STATUS_ORDER.includes(r.status) ? r.status : 'processing'])
    return { replay: false, order: (await ctx.db.query('select * from ngn_orders where id = $1', [id])).rows[0], payIn: r.payIn }
  } catch (e) {
    // Outcome unknown at the provider: keep the order and re-query it by our reference later.
    await ctx.db.query(`update ngn_orders set status = 'unknown', updated_at = now() where id = $1`, [id])
    throw e instanceof ApiError ? e : new ApiError(504, 'provider_timeout', `The provider did not confirm the order. Reference ${ourRef} will be re-checked.`)
  }
}

/** Re-queries an order by our reference (after a timeout or an unknown outcome). */
export async function requery(ctx: Ctx, a: LinqAdapter, ourRef: string) {
  const o = (await ctx.db.query('select * from ngn_orders where our_ref = $1', [ourRef])).rows[0]
  if (!o) throw new ApiError(404, 'order_not_found', 'No such order.')
  const r = await a.getOrder({ ourRef, orderId: o.linq_order_id ?? undefined })
  if (!r) return o
  await advance(ctx, o, r.status, r.orderId)
  return (await ctx.db.query('select * from ngn_orders where our_ref = $1', [ourRef])).rows[0]
}

/** Moves an order forward only; terminal states never change, out-of-order events never go back. */
async function advance(ctx: Ctx, o: { id: string; status: string }, status: string, orderId?: string) {
  if (!STATUS_ORDER.includes(status) || terminal(o.status)) return
  if (o.status !== 'unknown' && STATUS_ORDER.indexOf(status) < STATUS_ORDER.indexOf(o.status)) return
  await ctx.db.query(`update ngn_orders set status = $2, linq_order_id = coalesce(linq_order_id, $3), last_event_at = now(), updated_at = now() where id = $1`, [o.id, status, orderId ?? null])
}

/**
 * Webhook. PROVISIONAL SIGNATURE SCHEME (not from Linq documentation, which was unavailable):
 * header x-linq-signature = hex HMAC-SHA256(secret, `${x-linq-timestamp}.${rawBody}`), 5-minute
 * tolerance, event ids recorded for replay protection. Must be replaced by Linq's documented
 * scheme before enabling. Webhook amounts are never trusted: completion is confirmed by
 * re-querying the provider for the stored order.
 */
export async function handleWebhook(ctx: Ctx, a: LinqAdapter, raw: string, headers: { signature?: string; timestamp?: string }) {
  const secret = ctx.cfg.LINQ_WEBHOOK_SECRET
  if (!secret) throw new ApiError(503, 'not_configured', 'Webhooks are not configured.')
  const ts = Number(headers.timestamp)
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) throw new ApiError(401, 'unauthorized', 'Stale or missing webhook timestamp.')
  const want = createHmac('sha256', secret).update(`${headers.timestamp}.${raw}`).digest()
  let got: Buffer
  try {
    got = Buffer.from(headers.signature ?? '', 'hex')
  } catch {
    got = Buffer.alloc(0)
  }
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new ApiError(401, 'unauthorized', 'Bad webhook signature.')
  let ev: { id?: string; type?: string; data?: { reference?: string; orderId?: string; status?: string } }
  try {
    ev = JSON.parse(raw)
  } catch {
    throw bad('Webhook body must be JSON.')
  }
  if (!ev.id || !ev.data?.reference) throw bad('Webhook needs id and data.reference.')
  const fresh = await ctx.db.query('insert into webhook_events (provider, event_id, order_ref) values ($1,$2,$3) on conflict do nothing returning event_id', ['linq', ev.id, ev.data.reference])
  if (!fresh.rowCount) return { duplicate: true }
  const o = (await ctx.db.query('select * from ngn_orders where our_ref = $1', [ev.data.reference])).rows[0]
  if (!o) throw new ApiError(404, 'order_not_found', 'Unknown order reference.')
  if (ev.data.status === 'completed') {
    // Completion needs provider evidence, not just the webhook's word.
    const r = await a.getOrder({ ourRef: o.our_ref, orderId: o.linq_order_id ?? undefined })
    if (!r || r.status !== 'completed' || (r.amountUsdc !== undefined && BigInt(r.amountUsdc) !== BigInt(o.amount_usdc))) return { accepted: false, reason: 'provider does not confirm completion' }
  }
  await advance(ctx, o, ev.data.status ?? '', ev.data.orderId)
  return { accepted: true }
}
