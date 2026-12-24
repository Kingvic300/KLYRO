/** Klyro Connect takes only a percentage, inside each payment: no balance to top up, no charge for a call or a transaction, and no app paused for an old debt. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'
import { DevAppsService } from '../../src/service/dev-apps.service'
import { hashKey, meter } from '../../src/service/connect/connect'

const OWNER = `C${'FEETEST'.padEnd(55, 'A')}`
const KEY = `klyro_test_${'k'.repeat(32)}`
let ctx: Ctx
let app: Awaited<ReturnType<typeof createApp>>
const owed = async () => Number((await ctx.db.query('select usd from dev_balances where owner = $1', [OWNER])).rows[0].usd)

beforeAll(async () => {
  ctx = await testCtx()
  await migrate(ctx.db)
  app = await createApp(ctx)
  await ctx.db.query('delete from dev_usage where app_id = $1', ['app_feetest'])
  await ctx.db.query('delete from dev_apps where id = $1', ['app_feetest'])
  await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret) values ($1,$2,$3,$4,$5,$6,$7)', ['app_feetest', OWNER, 'Fee test', [], hashKey(KEY), 'klyro_test_kkk', 'whsec_x'])
  // A debt from when transactions were charged to a balance.
  await ctx.db.query('insert into dev_balances (owner, usd) values ($1, -5) on conflict (owner) do update set usd = -5', [OWNER])
})
afterAll(() => closeCtx(ctx))

describe('Connect fees', () => {
  it('an app with an old debt can still start something new', async () => {
    const r = await app.request('/v1/connect/payment-requests', { method: 'POST', headers: { 'x-klyro-key': KEY, 'content-type': 'application/json' }, body: '{}' })
    const j = (await r.json()) as { code: string }
    // Past the key check: refused for its empty body (or because Stellar is off here), never for a balance.
    expect(r.status).not.toBe(402)
    expect(r.status).not.toBe(401)
    expect(j.code).not.toBe('balance_required')
  })

  it('a transaction is counted and nothing is charged', async () => {
    for (const m of ['payment', 'naira_order', 'naira_payout', 'klyro_payout']) await meter(ctx, 'app_feetest', m, 100)
    expect(await owed()).toBe(-5)
    const s = new DevAppsService(ctx)
    const bill = await s.getAccountsByAddressDeveloperBilling(OWNER)
    expect(bill).toMatchObject({ balanceUsd: 0, topUp: null, pricing: { paymentFeeBps: 50, nairaInFeeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, nairaOutFeeBps: ctx.cfg.STELLAR_CASHOUT_FEE_BPS }, apps: [{ id: 'app_feetest', transactionsThisMonth: 4, callsThisMonth: 1 }] })
    // The estimate is the percentages and nothing else.
    const { month } = await s.getAccountsByAddressAppsByIdUsage('app_feetest', OWNER)
    expect(month.estimateUsd).toBeCloseTo((100 * (50 + ctx.cfg.STELLAR_ONRAMP_FEE_BPS + ctx.cfg.STELLAR_CASHOUT_FEE_BPS)) / 10_000, 2)
  })
})
