import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../../src/configuration/context'
import { STATES, transition } from '../../src/service/payments/lifecycle'
import { getPayment, listPayments, markUnknown, paymentsTick, stateOf, deriveBill } from '../../src/service/payments/payments'
import { closeCtx, testCtx } from '../helpers'

describe('allowed moves', () => {
  it('lets an open payment finish any way, and accepts a repeat of the same state', () => {
    expect(transition(null, 'INITIATED').refused).toBe(false)
    expect(transition('PROCESSING', 'SUCCESS').refused).toBe(false)
    expect(transition('UNKNOWN', 'FAILED').refused).toBe(false)
    for (const s of STATES) expect(transition(s, s)).toEqual({ state: s, refused: false })
  })
  it('never undoes an outcome or returns money twice', () => {
    for (const [from, to] of [['SUCCESS', 'FAILED'], ['SUCCESS', 'PROCESSING'], ['SUCCESS', 'REVERSED'], ['FAILED', 'SUCCESS'], ['REVERSED', 'REFUNDED'], ['REFUNDED', 'REFUND_PENDING']] as const)
      expect(transition(from, to)).toEqual({ state: 'RECONCILIATION_REQUIRED', refused: true })
  })
})

describe('payment states', () => {
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx()
  })
  afterAll(() => closeCtx(ctx))
  const address = `C${randomUUID()}`
  const drain = async () => {
    while ((await paymentsTick(ctx)).changed) {}
  }
  const intent = async (id: string) => (await ctx.db.query('select id, state, flagged_at from payment_intents where source_id = $1', [id])).rows[0]

  it('records each move, goes UNKNOWN without news, and flags an impossible move', async () => {
    const id = `bill_${randomUUID()}`
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, status, expires_at, paid_by, paid_tx) values ($1,'testnet','G','USDC','0.14','paid', now(), $2, 'h')`, [id, address])
    await ctx.db.query(`insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc, status, paid_by) values ($1,$2,$1,'airtime','p','Airtel airtime','08000000000',200,'0.14','paid',$2)`, [id, address])
    await drain()
    expect((await intent(id)).state).toBe('PROCESSING')
    await ctx.db.query(`update payment_intents set updated_at = now() - interval '2 hours' where source_id = $1`, [id])
    await markUnknown(ctx.db)
    expect((await intent(id)).state).toBe('UNKNOWN')
    await ctx.db.query(`update bill_orders set status = 'delivered' where id = $1`, [id])
    await drain()
    expect((await intent(id)).state).toBe('SUCCESS')
    await ctx.db.query(`update bill_orders set status = 'paid' where id = $1`, [id])
    await drain()
    const row = await intent(id)
    expect(row.state).toBe('RECONCILIATION_REQUIRED')
    expect(row.flagged_at).not.toBeNull()
    const p = await getPayment(ctx, { address }, row.id)
    expect(p!.history.map((h) => h.toState)).toEqual(['PROCESSING', 'UNKNOWN', 'SUCCESS', 'RECONCILIATION_REQUIRED'])
  })

  it('calls money on its way back a pending reversal', () => {
    const b = { address: 'C', amount_usdc: '1', amount_ngn: 100, product_name: 'x', customer_id: 'y', created_at: new Date(), paid_by: 'C', paid_tx: 'p', status: 'failed', refund_tx: 'sent-not-confirmed' }
    expect(stateOf(deriveBill(b))).toBe('REVERSAL_PENDING')
  })

  it('records wallet moves without listing them to the wallet', async () => {
    const id = `mv_${randomUUID()}`
    await ctx.db.query(
      `insert into wallet_moves (id, wallet, from_network, to_network, asset, amount_in, amount_out, min_amount_out, pay_to, deposit_address, recipient, deadline, status) values ($1,$2,'stellar','starknet','USDC','5','4.9','4.8','M','G','0x1', now(), 'awaiting_deposit')`,
      [id, address],
    )
    await drain()
    expect((await intent(id)).state).toBe('INITIATED')
    expect((await listPayments(ctx, { address }, {})).items.map((i) => i.order.source)).not.toContain('move')
  })
})
