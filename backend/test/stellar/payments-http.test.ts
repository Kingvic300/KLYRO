/** The payments routes are mounted and guarded. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Api, closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'

describe('payments routes', () => {
  let ctx: Ctx
  let api: Api
  beforeAll(async () => {
    ctx = await testCtx()
    api = new Api(createApp(ctx))
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  it('need a signed-in wallet, an app key, or staff', async () => {
    const w = `G${'A'.repeat(55)}`
    for (const p of [`/v1/stellar/accounts/${w}/payments`, `/v1/stellar/accounts/${w}/payments/pay_x`, '/v1/connect/payments', '/v1/connect/payments/pay_x', '/v1/admin/payments']) {
      const r = await api.req('GET', p)
      expect([401, 403], p).toContain(r.status)
    }
    // A Connect write with a bad Idempotency-Key never reaches the route without a key: the guard runs first.
    const r = await api.req('POST', '/v1/connect/payment-requests', {}, { 'idempotency-key': 'x' })
    expect([401, 403]).toContain(r.status)
  })
})
