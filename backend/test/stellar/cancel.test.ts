import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../../src/configuration/context'
import { BillsService } from '../../src/service/bills.service'
import { CashoutService } from '../../src/service/cashout.service'
import { StellarService } from '../../src/service/stellar.service'
import { closeCtx, testCtx } from '../helpers'

let ctx: Ctx
beforeAll(async () => {
  ctx = await testCtx({ BILLS_PROVIDER: 'mock' })
})
afterAll(() => closeCtx(ctx))

const request = async (to: string, status = 'open') => {
  const id = randomUUID()
  await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, status, expires_at) values ($1,'testnet',$2,'USDC','1',$3, now() + interval '1 hour')`, [id, to, status])
  return id
}
const statusOf = async (table: string, id: string) => (await ctx.db.query(`select status from ${table} where id = $1`, [id])).rows[0].status

describe('cancelling', () => {
  it('cancels an unpaid bill and its request, only for its owner', async () => {
    const r = await request('G')
    await ctx.db.query(`insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc) values ($1,'C1',$1,'airtime','p','Airtel airtime','08000000000',200,'1')`, [r])
    const svc = new BillsService(ctx)
    await expect(svc.postAccountsByAddressBillsByIdCancel(r, 'C2')).rejects.toThrow(/no longer/)
    await svc.postAccountsByAddressBillsByIdCancel(r, 'C1')
    expect(await statusOf('bill_orders', r)).toBe('cancelled')
    expect(await statusOf('payment_requests', r)).toBe('cancelled')
  })

  it('never cancels a bill or request whose payment is under way', async () => {
    const r = await request('C1', 'pending')
    await ctx.db.query(`insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc) values ($1,'C1',$1,'airtime','p','Airtel airtime','08000000000',200,'1')`, [r])
    await expect(new BillsService(ctx).postAccountsByAddressBillsByIdCancel(r, 'C1')).rejects.toThrow(/no longer/)
    await expect(new StellarService(ctx).postAccountsByAddressRequestsByIdCancel(r, 'C1')).rejects.toThrow()
    expect(await statusOf('payment_requests', r)).toBe('pending')
  })

  it('cancels your own open request', async () => {
    const r = await request('C1')
    const svc = new StellarService(ctx)
    await expect(svc.postAccountsByAddressRequestsByIdCancel(r, 'C2')).rejects.toThrow()
    await svc.postAccountsByAddressRequestsByIdCancel(r, 'C1')
    expect(await statusOf('payment_requests', r)).toBe('cancelled')
  })

  it('cancels a cash-out nothing was sent for, and not one being sent', async () => {
    const make = async (deposit: string | null) => {
      const r = await request('G')
      await ctx.db.query(
        `insert into cashout_orders (id, network, address, request_id, amount_ngn, amount_usdc, bank_code, bank_name, account_name, account_last4, deposit_tx, deadline, rate, pay_to)
         values ($1,'testnet','C1',$1,1500,'1','999','Bank','Ada','1234',$2, now() + interval '10 minutes', 1500, 'G')`,
        [r, deposit],
      )
      return r
    }
    const svc = new CashoutService(ctx)
    const unpaid = await make(null)
    await svc.postAccountsByAddressCashoutByIdCancel(unpaid, 'C1')
    expect(await statusOf('cashout_orders', unpaid)).toBe('expired')
    expect(await statusOf('payment_requests', unpaid)).toBe('cancelled')
    await expect(svc.postAccountsByAddressCashoutByIdCancel(await make('sending'), 'C1')).rejects.toThrow(/no longer/)
  })
})
