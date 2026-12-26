/**
 * Bills for Connect apps: airtime, and whatever else the bills provider sells. The app opens a bill and gets two ways to pay it:
 *
 *   pay      a payment request, for a user with a Klyro account (the popup, or its link)
 *   deposit  USDC from the app's own wallet to Klyro's deposit account, with the bill's memo. Klyro's fee is added here.
 *
 * Whichever comes first pays the bill and closes the other. If the provider fails, the money goes back: to the payer, or for a
 * deposit to the app's settlement address, fee included. Buying and refunding are the same as in the app (stellar/bills.ts).
 */
import type { Keypair } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { ApiError, bad, notFound, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { fromUnits, muxed, toUnits } from '../stellar/actions'
import { buyBill, checkCustomer, priceBill } from '../stellar/bills'
import { cashoutFee } from '../stellar/cashout'
import { paymasterTransfer } from '../stellar/core'
import { depositAccount } from '../stellar/deposits'
import { stellarNet, tokens } from '../stellar/net'
import { track } from '../stellar/payouts'
import type { DevApp } from './connect'
import { tellApp } from './notify'

type Row = Record<string, any>
export type BillStatus = 'awaiting_payment' | 'processing' | 'delivered' | 'refunding' | 'refunded' | 'expired' | 'cancelled'

/** `paid` is still being bought; `failed` always means the money is on its way back. */
const statusOf = (o: Row): BillStatus =>
  o.status === 'paid' ? 'processing' : o.status === 'failed' ? 'refunding' : o.status === 'awaiting_payment' && new Date(o.expires_at) < new Date() ? 'expired' : o.status

export function publicBill(o: Row) {
  return {
    id: o.id as string,
    status: statusOf(o),
    category: o.category as string,
    productId: o.product_id as string,
    product: o.product_name as string,
    customerId: o.customer_id as string,
    amountNgn: o.amount_ngn as number,
    amountUsdc: o.amount_usdc as string,
    /** An electricity bill's meter token, once delivered. */
    token: (o.token as string | null) ?? null,
    customerRef: (o.app_customer_ref as string | null) ?? null,
    metadata: o.metadata ?? null,
    depositTx: (o.deposit_tx as string | null) ?? null,
    refundTx: (o.refund_tx as string | null) ?? null,
    error: (o.error as string | null) ?? null,
    expiresAt: new Date(o.expires_at).toISOString(),
    createdAt: new Date(o.created_at).toISOString(),
  }
}

/** What a deposit must bring: the bill and Klyro's fee. */
const due = (o: Row) => toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)

/** The bill with its ways to pay, or none once it is paid or closed. */
function withPayment(ctx: Ctx, o: Row) {
  const open = statusOf(o) === 'awaiting_payment'
  const kp = depositAccount(ctx)
  return {
    bill: publicBill(o),
    pay: open ? { requestId: o.request_id as string, url: `${ctx.cfg.APP_URL}/pay/${o.request_id}`, asset: 'USDC', amount: o.amount_usdc as string } : null,
    deposit:
      open && kp && o.deposit_memo
        ? { address: kp.publicKey(), memo: String(o.deposit_memo), muxed: muxed(kp.publicKey(), String(o.deposit_memo)), asset: 'USDC', amount: fromUnits(due(o)), klyroFeeUsdc: (o.fee_usdc as string | null) ?? '0', refundTo: o.address as string }
        : null,
  }
}

export interface BillAsk {
  productId: string
  customerId: string
  amountNgn?: number
  idempotencyKey: string
  customerRef?: string
  metadata?: Record<string, unknown>
}

export async function openBill(ctx: Ctx, app: DevApp, i: BillAsk) {
  const prior = async () => (await ctx.db.query('select * from bill_orders where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0] as Row | undefined
  const before = await prior()
  if (before) return { ...withPayment(ctx, before), replayed: true }
  const { provider, product, amountNgn, amountUsdc } = await priceBill(ctx, i)
  await checkCustomer(provider, product, i.customerId)
  if (provider.needsCustomer) {
    const c = i.customerRef ? (await ctx.db.query('select verified_at from connect_naira_customers where app_id = $1 and customer_ref = $2', [app.id, i.customerRef])).rows[0] : null
    if (!c?.verified_at) throw new ApiError(400, 'customer_not_verified', 'Bills need a verified customer. Send customerRef, and register them first with POST /v1/connect/naira/customers.')
  }
  const n = stellarNet(ctx)!
  const [id, requestId] = [`bill_${randomToken(9)}`, randomToken(9)]
  const row = await tx(ctx.db, async (c) => {
    const settle = (await c.query('select coalesce(settlement_address, owner) as s from dev_apps where id = $1', [app.id])).rows[0].s as string
    // Never the phone or meter number: requests to an address are listable.
    await c.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5, now() + interval '30 minutes')`, [requestId, n.name, n.paymaster.publicKey(), amountUsdc, `Klyro bill ${id}`])
    const { rows } = await c.query(
      `insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc, app_id, app_customer_ref, idempotency_key, metadata, fee_usdc, deposit_memo, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, nextval('order_deposit_memo_seq'), now() + interval '30 minutes') on conflict (app_id, idempotency_key) where app_id is not null do nothing returning *`,
      [id, settle, requestId, product.category, product.id, product.name, i.customerId, amountNgn, amountUsdc, app.id, i.customerRef ?? null, i.idempotencyKey, i.metadata ? JSON.stringify(i.metadata) : null, cashoutFee(ctx, amountUsdc)],
    )
    // The same key twice at once: the first one stands, and this request is never shown.
    if (!rows[0]) await c.query('delete from payment_requests where id = $1', [requestId])
    return rows[0] as Row | undefined
  })
  return row ? { ...withPayment(ctx, row), replayed: false } : { ...withPayment(ctx, (await prior())!), replayed: true }
}

export async function getBill(ctx: Ctx, app: DevApp, id: string) {
  const o = (await ctx.db.query('select * from bill_orders where id = $1 and app_id = $2', [id, app.id])).rows[0]
  if (!o) throw notFound('No such bill for this app.')
  return withPayment(ctx, o)
}

export async function listBills(ctx: Ctx, app: DevApp, customerRef?: string) {
  const { rows } = await ctx.db.query('select * from bill_orders where app_id = $1 and ($2::text is null or app_customer_ref = $2) order by created_at desc limit 100', [app.id, customerRef ?? null])
  return rows.map(publicBill)
}

/** Calls off a bill nobody has paid. Its request closes in the same statement, and a later deposit is sent back. */
export async function cancelBill(ctx: Ctx, app: DevApp, id: string) {
  const { rows } = await ctx.db.query(
    `with r as (
       update payment_requests p set status = 'cancelled' from bill_orders b
        where b.id = $1 and b.app_id = $2 and b.status = 'awaiting_payment' and p.id = b.request_id and p.status in ('open', 'expired') returning p.id)
     update bill_orders b set status = 'cancelled', updated_at = now() from r where b.request_id = r.id and b.status = 'awaiting_payment' returning b.*`,
    [id, app.id],
  )
  if (rows[0]) {
    await tellBills(ctx, id)
    return { bill: publicBill(rows[0]) }
  }
  const { bill } = await getBill(ctx, app, id)
  if (bill.status === 'cancelled') return { bill }
  throw bad('This bill can no longer be cancelled: it is being paid or already closed.', 'not_cancellable')
}

/**
 * A deposit with a bill's memo arrived (worker, from depositTick). Too little, another asset, or a bill no longer waiting: all of
 * it goes back to the app's settlement address, and an open bill stays open. Otherwise the bill is claimed once and bought.
 */
export async function fundAppBill(ctx: Ctx, kp: Keypair, o: Row, d: { asset: 'XLM' | 'USDC' | null; amount: string }, txHash: string) {
  const n = stellarNet(ctx)!
  const from = { ...n, paymaster: kp }
  const got = toUnits(d.amount)
  const back = async (units: bigint) => (d.asset && units > 0n ? (await paymasterTransfer(from, tokens(n)[d.asset].contract, o.address, units)).hash : null)
  const need = due(o)
  const claimed =
    d.asset === 'USDC' && got >= need
      ? (
          await ctx.db.query(
            `with r as (
               update payment_requests p set status = 'cancelled' from bill_orders b
                where b.id = $1 and b.status = 'awaiting_payment' and b.expires_at > now() and p.id = b.request_id and p.status = 'open' returning p.id)
             update bill_orders b set status = 'paid', paid_by = b.address, deposit_tx = $2, updated_at = now() from r where b.request_id = r.id and b.status = 'awaiting_payment' returning b.*`,
            [o.id, txHash],
          )
        ).rows[0]
      : null
  if (!claimed) {
    const why = d.asset !== 'USDC' ? 'only USDC is accepted' : got < need ? `sent ${d.amount}, the bill needs ${fromUnits(need)}` : 'the bill is no longer waiting'
    return { forwarded: false, tx: await back(got), note: `${why}; sent back` }
  }
  // Klyro pays the provider from its paymaster, so the money moves there first. If this can't be told apart from done, healTick finds out.
  const sent = await paymasterTransfer(from, tokens(n).USDC.contract, n.paymaster.publicKey(), need, await track(ctx, `bill-forward:${o.id}`))
  await buyForwarded(ctx, o.id, sent.hash)
  if (got > need) await back(got - need).catch((e: Error) => ctx.log.error({ bill: o.id, err: e.message }, 'returning a bill overpayment failed'))
  return { forwarded: true, tx: sent.hash, note: got > need ? 'overpayment sent back' : null }
}

/** The deposit is in the paying account: buy the bill. Claimed by setting forwarded_tx, so it is bought once. */
export async function buyForwarded(ctx: Ctx, id: string, hash: string) {
  const { rows } = await ctx.db.query(`update bill_orders set forwarded_tx = $2, updated_at = now() where id = $1 and status = 'paid' and deposit_tx is not null and forwarded_tx is null returning *`, [id, hash])
  if (rows[0]) await buyBill(ctx, rows[0])
  await tellBills(ctx, id)
}

/** The deposit certainly never left the deposit account: send it on again, then buy (healTick). */
export async function forwardAgain(ctx: Ctx, id: string) {
  const o = (await ctx.db.query(`select * from bill_orders where id = $1 and status = 'paid' and deposit_tx is not null and forwarded_tx is null`, [id])).rows[0]
  const kp = depositAccount(ctx)
  if (!o || !kp) return
  const n = stellarNet(ctx)
  if (!n) throw unavailable('Stellar is not enabled.')
  const sent = await paymasterTransfer({ ...n, paymaster: kp }, tokens(n).USDC.contract, n.paymaster.publicKey(), due(o), await track(ctx, `bill-forward:${id}`))
  await buyForwarded(ctx, id, sent.hash)
}

/** Tells apps about bills whose status changed since they last heard, once each (worker, and right after a change). */
export async function tellBills(ctx: Ctx, only: string | null = null) {
  const { rows } = await ctx.db.query(`select id, status from bill_orders where app_id is not null and status <> 'awaiting_payment' and app_told is distinct from status and ($1::text is null or id = $1) order by updated_at limit 50`, [only])
  for (const b of rows)
    await tx(ctx.db, async (c) => {
      const o = (await c.query('update bill_orders set app_told = status where id = $1 and status = $2 and app_told is distinct from status returning *', [b.id, b.status])).rows[0]
      if (o) await tellApp(ctx, c, o.app_id, `bill.${statusOf(o)}`, publicBill(o))
    }).catch((e: Error) => ctx.log.warn({ bill: b.id, err: e.message }, 'bill webhook failed; will retry'))
}
