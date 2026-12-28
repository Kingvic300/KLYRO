/** Cash-out routes: USDC to a Nigerian bank. The order lifecycle is in stellar/cashout.ts. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { bad, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { fromUnits, toUnits } from './stellar/actions'
import { stellarNet, type StellarDeployment } from './stellar/net'
import { bankFields, banks, cashoutFee, cashoutOff, cashoutRateShown, linq, publicOrder, quotePayout, refresh, refundStranded } from './stellar/cashout'
import { cancelAny, openAny, quoteAny } from './stellar/cashout-any'
import { event } from './stellar/events'
import { assertNotLocked } from './stellar/locks'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const record = (address: string, title: string, detail: unknown) => event(ctx, { address, kind: 'cashout', title, detail })

  const on = (): StellarDeployment => {
    const why = cashoutOff(ctx)
    if (why) throw unavailable(why, 'cashout_off')
    return stellarNet(ctx)!
  }
  return { record, on }
}

@Injectable()
export class CashoutService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getCashoutOptions() {
    const ctx = this.ctx
    const why = cashoutOff(ctx)
    if (why) return ({ enabled: false, reason: why, banks: [], rate: null, feeBps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS, feeMinUsdc: ctx.cfg.STELLAR_CASHOUT_FEE_MIN_USDC })
    const [list, rate] = await Promise.all([banks(ctx), cashoutRateShown(ctx).catch(() => null)])
    return { enabled: true, banks: list, rate, feeBps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS, feeMinUsdc: ctx.cfg.STELLAR_CASHOUT_FEE_MIN_USDC }
  }

  async postAccountsByAddressCashoutVerifyBank(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { on } = helpers(ctx)
    on()
    await rateLimit(ctx.redis, `cashout:vb:${wallet}`, 20, 3600)
    const i = body(z.object(bankFields))
    const v = await linq<{ accountName?: string; bankName?: string }>(ctx, '/b2b/verifybank', { method: 'POST', body: { bankCode: i.bankCode, accountNumber: i.accountNumber } })
    if (!v.accountName) throw bad('The bank did not recognise that account.', 'bank_not_found')
    return { accountName: v.accountName, bankName: v.bankName ?? null }
  }

  async postAccountsByAddressCashout(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { on } = helpers(ctx)
    const address = wallet
    const n = on()
    await rateLimit(ctx.redis, `cashout:q:${address}`, 10, 3600)
    // viaApp: opened from that app's cashOut() popup; the app then gets cashout.<status> webhooks.
    const i = body(z.object({ ...bankFields, amountNgn: z.number().min(100).max(ctx.cfg.LINQ_MAX_NGN), viaApp: z.string().regex(/^app_[\w-]{1,40}$/).optional() }))
    const viaApp = i.viaApp ? ((await ctx.db.query('select id from dev_apps where id = $1 and revoked_at is null', [i.viaApp])).rows[0]?.id ?? null) : null
    // Priced only: Linq hears of it once the user has paid (fundCashout).
    const opened = await quotePayout(ctx, { bankCode: i.bankCode, accountNumber: i.accountNumber, amountNgn: i.amountNgn, owner: address })
    const usdc = opened.amount_usdc as string
    const fee = cashoutFee(ctx, usdc, viaApp ? 0 : ctx.cfg.STELLAR_CASHOUT_FEE_MIN_USDC) // an app's own users pay what its docs say
    const total = fromUnits(toUnits(usdc) + (fee ? toUnits(fee) : 0n))
    // The user pays Klyro the amount and the fee, tied to this order; Klyro then funds Linq.
    const requestId = randomToken(9)
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5,$6)`, [requestId, n.name, n.paymaster.publicKey(), total, `Klyro cash-out ${opened.id}`, opened.deadline ?? new Date(Date.now() + 30 * 60_000)])
    const row = (await ctx.db.query(`update cashout_orders set fee_usdc = $2, request_id = $3, via_app_id = $4 where id = $1 returning *`, [opened.id, fee, requestId, viaApp])).rows[0]
    return { order: publicOrder(row), klyroFee: fee ? { asset: 'USDC', amount: fee, bps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS } : null, requestId, action: { type: 'transfer', asset: 'USDC', to: n.paymaster.publicKey(), amount: total } }
  }

  /** Cashing out a coin held on another network: one payment to `deposit`, and Klyro swaps it and pays the bank. `dry`: the price only. */
  async postAccountsByAddressCashoutAny(wallet: string, body: Reader) {
    const ctx = this.ctx
    helpers(ctx).on()
    const from = z.object({ chain: z.string().trim().toLowerCase().max(20), asset: z.string().trim().toUpperCase().max(12), amount: z.string().trim().regex(/^\d{1,30}(\.\d{1,18})?$/, 'a decimal amount as text, like "25.5"'), refundTo: z.string().trim().max(200) }).strict()
    const i = body(z.union([z.object({ dry: z.literal(true), from }), z.object({ ...bankFields, dry: z.literal(false).optional(), from })]))
    const leastFee = ctx.cfg.STELLAR_CASHOUT_FEE_MIN_USDC
    if (i.dry) {
      await rateLimit(ctx.redis, `cashout:p:${wallet}`, 240, 3600)
      return { quote: await quoteAny(ctx, wallet, i.from, leastFee) }
    }
    await rateLimit(ctx.redis, `cashout:q:${wallet}`, 10, 3600)
    await assertNotLocked(ctx, wallet)
    const { order, deposit } = await openAny(ctx, { bankCode: i.bankCode, accountNumber: i.accountNumber, owner: wallet, from: i.from, leastFee })
    return { order: publicOrder(order), deposit }
  }

  async postAccountsByAddressCashoutByIdDeposit(id: string, wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    const i = body(z.object({ txHash: z.string().regex(/^[0-9a-f]{64}$/) }))
    const { rows } = await ctx.db.query('select * from cashout_orders where id = $1 and address = $2 and app_id is null', [id, address])
    const o = rows[0]
    if (!o) throw notFound()
    // Paid to Klyro: Klyro recorded the deposit itself when it funded Linq.
    if (o.status !== 'awaiting_deposit' || o.request_id || o.bridge_in_id) return ({ order: publicOrder(o) })
    // Only a confirmed transfer from this account, of this amount, to this order's address counts.
    const paid = await ctx.db.query(
      `select 1 from stellar_events where tx_hash = $1 and address = $2 and status = 'confirmed' and detail->'action'->>'to' = $3 and detail->'action'->>'amount' = $4 and detail->'action'->>'asset' = 'USDC'`,
      [i.txHash, address, o.pay_to, o.amount_usdc],
    )
    if (!paid.rowCount) throw bad('That transaction is not this cash-out deposit.', 'not_deposit')
    const up = await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [o.id, i.txHash])
    await record(address, `Cash-out started: ₦${o.amount_ngn} to ${o.bank_name} ••${o.account_last4}`, { orderId: o.id, tx: i.txHash })
    return { order: publicOrder(up.rows[0] ?? o) }
  }

  /** Newest first, a page at a time: `before` is the previous page's nextCursor. */
  /** Calls off a cash-out nothing was sent for. An order already opened with Linq lapses there on its own. */
  async postAccountsByAddressCashoutByIdCancel(id: string, wallet: string) {
    const any = (await this.ctx.db.query('select * from cashout_orders where id = $1 and address = $2 and app_id is null and bridge_in_id is not null', [id, wallet])).rows[0]
    if (any) return (await cancelAny(this.ctx, any), { ok: true })
    const { rows } = await this.ctx.db.query(
      `with r as (
         update payment_requests p set status = 'cancelled' from cashout_orders c
          where c.id = $1 and c.address = $2 and c.status = 'awaiting_deposit' and c.deposit_tx is null and p.id = c.request_id and p.status in ('open', 'expired') returning p.id)
       update cashout_orders c set status = 'expired', error = 'Cancelled by you. Nothing was sent.', updated_at = now()
         from r where c.request_id = r.id and c.status = 'awaiting_deposit' and c.deposit_tx is null returning c.id`,
      [id, wallet],
    )
    if (!rows[0]) throw bad('This cash-out can no longer be cancelled: it is being sent or already closed.', 'not_cancellable')
    return { ok: true }
  }

  async getAccountsByAddressCashout(wallet: string, query?: Reader) {
    const ctx = this.ctx
    const q = query ? query(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), before: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v.replace(' ', 'T'))), 'Not a cursor.').optional(), status: z.enum(['active', 'paid', 'refunded']).optional() })) : { limit: 50, before: undefined, status: undefined }
    const statuses = q.status === 'active' ? ['awaiting_deposit', 'deposited', 'processing', 'refund_due', 'refunding'] : q.status === 'paid' ? ['success'] : q.status === 'refunded' ? ['refunded', 'failed', 'expired'] : null
    // Opening the list settles a stranded cash-out at once, even if the worker was asleep.
    if (!cashoutOff(ctx)) await refundStranded(ctx, wallet).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'stranded cash-out check failed'))
    // A cash-out that was never paid (closed at review) is not a cash-out: leave it out.
    const { rows } = await ctx.db.query(
      `select *, created_at::text as cursor_at from cashout_orders where address = $1 and app_id is null
         and not (status in ('awaiting_deposit', 'expired') and deposit_tx is null and refund_tx is null and converting_at is null)
         and ($2::timestamptz is null or created_at < $2) and ($3::text[] is null or status = any($3))
       order by created_at desc limit $4`,
      [wallet, q.before ?? null, statuses, q.limit + 1],
    )
    const more = rows.length > q.limit
    const page = rows.slice(0, q.limit)
    return { items: page.map(publicOrder), nextCursor: more ? (page[page.length - 1].cursor_at as string) : null }
  }

  async getAccountsByAddressCashoutById(id: string, wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from cashout_orders where id = $1 and address = $2 and app_id is null', [id, wallet])
    if (!rows[0]) throw notFound()
    const o = cashoutOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return { order: publicOrder(o) }
  }
}
