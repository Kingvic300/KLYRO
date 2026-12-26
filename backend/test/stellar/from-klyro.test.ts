/** What a payment from Klyro's own account was: a refund is never called a naira purchase. */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { reasons } from '../../src/service/stellar/from-klyro'

let ctx: Ctx
const clear = async () => {
  await ctx.db.query(`delete from bridge_orders where id = 'brg_why'`)
  await ctx.db.query(`delete from onramp_orders where id = 'on_why'`)
}
beforeAll(async () => {
  ctx = await testCtx()
  await clear()
})
afterAll(async () => {
  await clear()
  await closeCtx(ctx)
})

it('names a refund with the payment it gives back, a purchase as a purchase, and guesses nothing', async () => {
  await ctx.db.query(`insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline, status, deposit_tx, refund_tx) values ('brg_why', 'CME', 'testnet', 'USDC', '0.5', 'x', 'monad', 'MON', '0x1', 'd', '', 'd', '1', '1', 18, now(), 'refunded', 'why-paid', 'why-back')`)
  await ctx.db.query(`insert into onramp_orders (id, address, network, customer_ref, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, status, delivered_tx) values ('on_why', 'CME', 'testnet', 'c', '1', '0', '1', '1500', '1500', 'b', '1', 'n', now(), 'delivered', 'why-bought')`)
  const r = await reasons(ctx, ['why-back', 'why-bought', 'why-unknown'])
  expect(r.get('why-back')).toEqual({ why: 'refund', refundOf: 'why-paid' })
  expect(r.get('why-bought')).toEqual({ why: 'bought', refundOf: null })
  expect(r.has('why-unknown')).toBe(false)
  expect((await reasons(ctx, [])).size).toBe(0)
})
