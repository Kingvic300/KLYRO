/** Bill payment routes: airtime, data, electricity and TV. The order lifecycle is in stellar/bills.ts. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { randomToken } from '../utils/encoding'
import { stellarNet } from './stellar/net'
import { billsProvider, category, findProduct } from './stellar/bills'
import { event } from './stellar/events'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const record = (address: string, title: string, detail: unknown) => event(ctx, { address, kind: 'bill', title, detail })

  const provider = () => {
    const p = billsProvider(ctx)
    if (!p || !stellarNet(ctx)) throw unavailable('Bills are not enabled on this deployment.', 'not_configured')
    return p
  }
  return { record, provider }
}

@Injectable()
export class BillsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getBillsCatalog(query: Reader) {
    const ctx = this.ctx
    const { provider } = helpers(ctx)
    const q = query(z.object({ category }))
    const p = provider()
    const items = await p.catalog(q.category)
    return { provider: p.name, ngnPerUsd: p.rate ? await p.rate().catch(() => ctx.cfg.NGN_PER_USD) : ctx.cfg.NGN_PER_USD, needsCustomer: !!p.needsCustomer, items }
  }

  async postBillsVerify(ipHash: string, body: Reader) {
    const ctx = this.ctx
    const { provider } = helpers(ctx)
    await rateLimit(ctx.redis, `bills:v:${ipHash}`, 30, 60)
    const i = body(z.object({ productId: z.string().max(80), customerId: z.string().regex(/^[0-9-]{6,20}$/) }))
    const p = provider()
    const product = await findProduct(p, i.productId)
    if (!product) throw notFound('No such product.')
    const name = await p.verify(product, i.customerId)
    if (!name) throw new ApiError(422, 'invalid_customer', product.customer === 'meter' ? 'That meter number was not found.' : product.customer === 'smartcard' ? 'That smartcard number was not found.' : 'That phone number is not valid.')
    return { name }
  }

  async postAccountsByAddressBills(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, provider } = helpers(ctx)
    const address = wallet
    await rateLimit(ctx.redis, `bills:o:${address}`, 20, 3600)
    const i = body(z.object({ productId: z.string().max(80), customerId: z.string().regex(/^[0-9-]{6,20}$/), amountNgn: z.number().int().min(50).max(500_000).optional() }))
    const p = provider()
    const n = stellarNet(ctx)!
    const product = await findProduct(p, i.productId)
    if (!product) throw notFound('No such product.')
    const amountNgn = product.amountNgn ?? i.amountNgn
    if (!amountNgn) throw bad('Enter an amount.')
    if (product.customer !== 'phone' && !(await p.verify(product, i.customerId))) throw new ApiError(422, 'invalid_customer', 'That customer number was not found.')
    let customerRef: string | undefined
    if (p.needsCustomer) {
      customerRef = (await ctx.db.query('select customer_ref from linq_customers where address = $1 and verified_at is not null', [address])).rows[0]?.customer_ref
      if (!customerRef) throw new ApiError(400, 'customer_not_verified', 'Verify your NIN once under Buy with naira, then pay bills.')
    }
    if (p.name === 'linq' && (amountNgn < 100 || amountNgn > 50_000)) throw bad('Airtime is ₦100 to ₦50,000.')
    const rate = p.rate ? await p.rate() : ctx.cfg.NGN_PER_USD
    const amountUsdc = (Math.ceil((amountNgn / rate) * 100) / 100).toFixed(2)
    const id = `bill_${randomToken(8)}`
    const requestId = randomToken(9)
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5, now() + interval '30 minutes')`, [
      requestId,
      n.name,
      n.paymaster.publicKey(),
      amountUsdc,
      `Klyro bill ${id}`, // never the phone or meter number: requests to an address are listable
    ])
    await ctx.db.query(`insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
      id,
      address,
      requestId,
      product.category,
      product.id,
      product.name,
      i.customerId,
      amountNgn,
      amountUsdc,
    ])
    await record(address, `Bill started: ${product.name}, ₦${amountNgn.toLocaleString()}`, { orderId: id, amountUsdc })
    return { orderId: id, requestId, to: n.paymaster.publicKey(), amountUsdc, amountNgn, product }
  }

  /** Calls off a bill that was never paid. Closing its request in the same statement means it can no longer be paid. */
  async postAccountsByAddressBillsByIdCancel(id: string, wallet: string) {
    const ctx = this.ctx
    const { record } = helpers(ctx)
    const { rows } = await ctx.db.query(
      `with r as (
         update payment_requests p set status = 'cancelled' from bill_orders b
          where b.id = $1 and b.address = $2 and b.status = 'awaiting_payment' and p.id = b.request_id and p.status in ('open', 'expired') returning p.id)
       update bill_orders b set status = 'cancelled', updated_at = now() from r where b.request_id = r.id and b.status = 'awaiting_payment' returning b.product_name`,
      [id, wallet],
    )
    if (!rows[0]) throw bad('This bill can no longer be cancelled: it is being paid or already closed.', 'not_cancellable')
    await record(wallet, `Bill cancelled: ${rows[0].product_name}`, { orderId: id })
    return { ok: true }
  }

  async getAccountsByAddressBills(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from bill_orders where address = $1 order by created_at desc limit 50', [wallet])
    return ({
      items: rows.map((o) => ({ id: o.id, category: o.category, product: o.product_name, customerId: o.customer_id, amountNgn: o.amount_ngn, amountUsdc: o.amount_usdc, status: o.status, token: o.token, error: o.error, refundTx: o.refund_tx, requestId: o.request_id, createdAt: o.created_at })),
    })
  }
}
