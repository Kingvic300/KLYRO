/** Payments: one status per payment, projected from its order, and Idempotency-Key on developer writes. */
import { lastValueFrom, of, throwError } from 'rxjs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { deriveBill, deriveBridge, deriveCashout, deriveOnramp, getPayment, listPayments, paymentsTick } from '../../src/service/payments/payments'
import { IdempotencyInterceptor } from '../../src/interceptors/idempotency.interceptor'
import { vars } from '../../src/utils/request'

const cash = { id: 'c', address: 'GU', amount_usdc: '50', amount_ngn: '75000', bank_name: 'GTBank', account_last4: '4821', created_at: new Date(), refund_tx: null, refund_amount: null, linq_order_id: 'L1', paid_ngn: null }

describe('status of a cash-out', () => {
  it('is completed only when the bank was paid, not when the deposit landed', () => {
    expect(deriveCashout({ ...cash, status: 'awaiting_deposit', deposit_tx: null }).status).toBe('created')
    expect(deriveCashout({ ...cash, status: 'awaiting_deposit', deposit_tx: 'sending' }).legs[0].status).toBe('pending')
    const deposited = deriveCashout({ ...cash, status: 'processing', deposit_tx: 'd1' })
    expect(deposited.status).toBe('processing')
    expect(deposited.legs.map((l) => [l.step, l.status])).toEqual([
      ['deposit', 'confirmed'],
      ['bank_payout', 'pending'],
    ])
    const paid = deriveCashout({ ...cash, status: 'success', deposit_tx: 'd1', paid_ngn: '74990' })
    expect(paid.status).toBe('completed')
    expect(paid.legs[1]).toMatchObject({ step: 'bank_payout', status: 'confirmed', providerRef: 'L1', amount: '74990' })
  })
  it('money that arrived and was not returned needs a person', () => {
    expect(deriveCashout({ ...cash, status: 'failed', deposit_tx: 'd1' }).status).toBe('requires_attention')
    expect(deriveCashout({ ...cash, status: 'refund_due', deposit_tx: 'd1' }).status).toBe('requires_attention')
    expect(deriveCashout({ ...cash, status: 'failed', deposit_tx: null }).status).toBe('failed')
    expect(deriveCashout({ ...cash, status: 'expired', deposit_tx: null }).status).toBe('expired')
    const back = deriveCashout({ ...cash, status: 'refunded', deposit_tx: 'd1', refund_tx: 'r1', refund_amount: '49.5' })
    expect(back.status).toBe('refunded')
    expect(back.legs.map((l) => [l.step, l.status])).toEqual([
      ['deposit', 'confirmed'],
      ['bank_payout', 'failed'],
      ['refund', 'confirmed'],
    ])
  })
})

describe('status of the other flows', () => {
  it('a naira purchase completes when the tokens reach the wallet', () => {
    const o = { id: 'o', address: 'GU', amount_ngn: '50000', amount_usdc: '32.6', deliver_usdc: '32.3', asset: 'USDC', created_at: new Date(), linq_order_id: 'L2', received_tx: null, delivered_tx: null }
    expect(deriveOnramp({ ...o, status: 'awaiting_payment' }).status).toBe('created')
    expect(deriveOnramp({ ...o, status: 'received', received_tx: 'r' }).status).toBe('processing')
    expect(deriveOnramp({ ...o, status: 'delivered', received_tx: 'r', delivered_tx: 'd' })).toMatchObject({ status: 'completed', amount: '32.3' })
    expect(deriveOnramp({ ...o, status: 'failed', received_tx: 'r' }).status).toBe('requires_attention')
    expect(deriveOnramp({ ...o, status: 'expired' }).status).toBe('expired')
  })
  it('a bill: paid, delivered, or refunded', () => {
    const b = { id: 'b', address: 'GU', amount_usdc: '1.34', amount_ngn: 2000, product_name: 'MTN airtime', customer_id: '0803', created_at: new Date(), paid_by: 'GU', paid_tx: 'p', refund_tx: null }
    expect(deriveBill({ ...b, status: 'paid' }).status).toBe('processing')
    expect(deriveBill({ ...b, status: 'delivered' }).status).toBe('completed')
    expect(deriveBill({ ...b, status: 'failed' }).status).toBe('requires_attention')
    expect(deriveBill({ ...b, status: 'refunded', refund_tx: 'x' }).status).toBe('refunded')
  })
  it('a bridge waits for the destination', () => {
    const br = { id: 'x', address: 'GU', asset: 'USDC', amount_in: '10', dest_chain: 'base', dest_symbol: 'USDC', recipient: '0xabc', amount_out: '9.9', created_at: new Date(), deposit_tx: 'd', dest_tx: null, refund_tx: null }
    expect(deriveBridge({ ...br, status: 'deposited' }).status).toBe('source_confirmed')
    expect(deriveBridge({ ...br, status: 'processing' }).status).toBe('awaiting_destination')
    expect(deriveBridge({ ...br, status: 'incomplete' }).status).toBe('requires_attention')
    expect(deriveBridge({ ...br, status: 'success', dest_tx: '0xd' }).legs[1]).toMatchObject({ step: 'destination', network: 'base', status: 'confirmed', txHash: '0xd' })
  })
})

describe('payments in the database', () => {
  let ctx: Ctx
  const id = `pt${Date.now()}`
  const ADDR = 'GPAYMENTSTEST'
  beforeAll(async () => {
    ctx = await testCtx()
    await ctx.db.query('delete from payment_outbox')
    await ctx.db.query(`insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret) values ('app_paytest', 'GOWNER', 'Pay test', '{}', $1, 'klyro_test_p', 'whsec_p') on conflict (id) do nothing`, ['h' + Math.random()])
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  const set = (status: string, extra = '') => ctx.db.query(`update cashout_orders set status = $2${extra} where id = $1`, [id, status])

  it('follows the order, records every change once, and keeps the trail', async () => {
    await ctx.db.query(
      `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, fee_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, app_id)
       values ($1, $2, 'mainnet', '75000', '50', '0.5', '1500', '058', 'GTBank', '4821', 'ADA OBI', 'GLINQ', now() + interval '10 minutes', 'app_paytest')`,
      [id, ADDR],
    )
    await paymentsTick(ctx)
    const [p] = (await listPayments(ctx, { address: ADDR }, {})).items
    expect(p).toMatchObject({ kind: 'cash_out', status: 'created', amount: '50', fiatAmount: '75000', destination: 'GTBank ••4821', order: { source: 'cashout', id } })

    await set('processing', `, deposit_tx = 'dep1'`)
    await paymentsTick(ctx)
    await paymentsTick(ctx) // nothing queued: no duplicate history
    await set('success', `, paid_ngn = '74990'`)
    await paymentsTick(ctx)

    const full = (await getPayment(ctx, { address: ADDR }, p.id))!
    expect(full.status).toBe('completed')
    expect(full.completedAt).not.toBeNull()
    expect(full.history.map((h) => h.to)).toEqual(['created', 'processing', 'completed'])
    expect(full.legs.map((l) => [l.step, l.status, l.txHash ?? l.providerRef])).toEqual([
      ['deposit', 'confirmed', 'dep1'],
      ['bank_payout', 'confirmed', null],
    ])
    // Apps see their own payments only; wallets only theirs.
    expect((await listPayments(ctx, { appId: 'app_paytest' }, {})).items.map((x) => x.id)).toContain(p.id)
    expect(await getPayment(ctx, { appId: 'app_other' }, p.id)).toBeNull()
    expect(await getPayment(ctx, { address: 'GSOMEONEELSE' }, p.id)).toBeNull()
    // The history is never edited.
    await expect(ctx.db.query(`update payment_events set note = 'x' where intent_id = $1`, [p.id])).rejects.toThrow(/never edited/)
  })
})

describe('Idempotency-Key', () => {
  let ctx: Ctx
  let i: IdempotencyInterceptor
  const app = { id: `app_idem${Date.now()}` }
  beforeAll(async () => {
    ctx = await testCtx()
    i = new IdempotencyInterceptor(ctx)
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  const call = (key: string | undefined, body: string, handler: () => unknown) => {
    const req = { method: 'POST', path: '/v1/connect/payment-requests', rawBody: Buffer.from(body), header: (n: string) => (n === 'idempotency-key' ? key : undefined) } as never
    vars(req).set('devApp', app)
    const headers: Record<string, string> = {}
    const res = { statusCode: 201, status(c: number) { this.statusCode = c; return this }, setHeader: (k: string, v: string) => (headers[k] = v) }
    const h = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as never
    return lastValueFrom(i.intercept(h, { handle: () => (handler as () => never)() })).then((b) => ({ body: b, status: res.statusCode, headers }))
  }

  it('runs once and replays the first answer', async () => {
    let runs = 0
    const handler = () => (runs++, of({ id: `req_${runs}` }))
    const a = await call('key-aaaaaaaa', '{"amount":"5"}', handler)
    const b = await call('key-aaaaaaaa', '{"amount":"5"}', handler)
    expect(runs).toBe(1)
    expect(b).toEqual({ body: { id: 'req_1' }, status: 201, headers: { 'Idempotent-Replayed': 'true' } })
    expect(a.body).toEqual(b.body)
  })
  it('refuses the same key for another request', async () => {
    await call('key-bbbbbbbb', '{"amount":"5"}', () => of({ ok: 1 }))
    await expect(call('key-bbbbbbbb', '{"amount":"6"}', () => of({ ok: 2 }))).rejects.toMatchObject({ status: 422 })
  })
  it('a failed request frees its key for a retry', async () => {
    await expect(call('key-cccccccc', '{}', () => throwError(() => new Error('provider down')))).rejects.toThrow('provider down')
    expect((await call('key-cccccccc', '{}', () => of({ ok: true }))).body).toEqual({ ok: true })
  })
  it('without the header, every request runs', async () => {
    let runs = 0
    await call(undefined, '{}', () => of(++runs))
    await call(undefined, '{}', () => of(++runs))
    expect(runs).toBe(2)
  })
})
