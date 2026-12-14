import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../../src/configuration/context'
import { billsTick } from '../../src/service/stellar/bills'
import { closeCtx, testCtx } from '../helpers'

let ctx: Ctx
beforeAll(async () => {
  ctx = await testCtx({ BILLS_PROVIDER: 'mock' })
})
afterAll(() => closeCtx(ctx))

async function order(requestStatus: string, lapsedHours: number) {
  const id = `bill_${randomUUID()}`
  await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, status, expires_at) values ($1,'testnet','G','USDC','0.14',$2, now() - make_interval(hours => $3))`, [id, requestStatus, lapsedHours])
  await ctx.db.query(`insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc) values ($1,'C',$1,'airtime','p','Airtel airtime','08000000000',200,'0.14')`, [id])
  return id
}
const status = async (id: string) => (await ctx.db.query('select status from bill_orders where id = $1', [id])).rows[0].status

describe('unpaid bills', () => {
  it('expire a day after their payment request lapsed, and not before', async () => {
    const old = await order('open', 25)
    const recent = await order('open', 1)
    const paying = await order('pending', 25)
    const paid = await order('paid', 25)
    await billsTick(ctx)
    expect(await status(old)).toBe('expired')
    expect(await status(recent)).toBe('awaiting_payment')
    // Money may be on its way or has arrived: never closed as unpaid.
    expect(await status(paying)).toBe('awaiting_payment')
    expect(await status(paid)).toBe('awaiting_payment')
  })
})
