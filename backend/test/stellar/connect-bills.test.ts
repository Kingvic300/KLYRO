/** Klyro Connect bills, schedules and shared accounts: paid once, refunded in full, private to the app, and stopped when asked. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { createApp } from '../../src/app'
import { migrate } from '../../src/data/migrate'
import { hashKey } from '../../src/service/connect/connect'
import { buyForwarded, fundAppBill } from '../../src/service/connect/bills'
import { approveSchedule, scheduleRan, schedulesTick } from '../../src/service/connect/schedules'
import { share, sharedWith, unshare } from '../../src/service/connect/shared'
import { billsTick, fulfilBill } from '../../src/service/stellar/bills'
import { stellarNet } from '../../src/service/stellar/net'

const pay = vi.hoisted(() => vi.fn())
vi.mock('../../src/service/stellar/core', async (orig) => ({ ...(await orig<typeof import('../../src/service/stellar/core')>()), paymasterTransfer: pay }))
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), balancesOf: async () => ({ USDC: '125000000', XLM: '0' }) }))
vi.mock('../../src/service/stellar/incoming', async (orig) => ({ ...(await orig<object>()), scanIncoming: async () => {} }))

const [APP, OTHER] = ['app_billtest', 'app_billother']
const HOOK = 'https://example.com/bill-hook'
const KEY = `klyro_test_${'b'.repeat(32)}`
const KEY2 = `klyro_test_${'c'.repeat(32)}`
const G = Keypair.random().publicKey()
const PAYMASTER = Keypair.random()
const DEPOSIT = Keypair.random()
const WALLET = StrKey.encodeContract(Keypair.random().rawPublicKey())
const PAYEE = StrKey.encodeContract(Keypair.random().rawPublicKey())
let ctx: Ctx
let app: ReturnType<typeof createApp>
let n = 0

const call = async (method: string, path: string, body?: unknown, key = KEY) => {
  const r = await app.request(`/v1/connect${path}`, { method, headers: { 'x-klyro-key': key, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const heard = async (id: string) => {
  const { rows } = await ctx.db.query('select payload from webhook_deliveries where url = $1 order by id', [HOOK])
  return rows.map((x) => (typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload)).filter((x) => x.data.id === id)
}
const names = async (id: string) => (await heard(id)).map((x) => x.event)
const bill = (over: Record<string, unknown> = {}) => call('POST', '/bills', { productId: 'mtn', customerId: '08031234567', amountNgn: 1000, idempotencyKey: `bill-key-${++n}-${Date.now()}`, ...over })
const row = async (id: string) => (await ctx.db.query('select * from bill_orders where id = $1', [id])).rows[0]
const deposit = async (id: string, asset: 'USDC' | 'XLM', amount: string, hash = `dep-${++n}`) => fundAppBill(ctx, DEPOSIT, await row(id), { asset, amount }, hash)
const moves = () => pay.mock.calls.map((c) => [c[0].paymaster.publicKey(), c[2], c[3]])
const clean = async () => {
  await ctx.db.query('delete from webhook_deliveries where url = $1', [HOOK])
  await ctx.db.query(`delete from payouts where key in (select 'bill-forward:' || id from bill_orders where app_id = any($1) union select 'bill-refund:' || id from bill_orders where app_id = any($1))`, [[APP, OTHER]])
  await ctx.db.query('delete from stellar_recurring where address = $1', [WALLET])
  await ctx.db.query('delete from stellar_events where address = $1', [WALLET])
  await ctx.db.query('delete from stellar_incoming where address = $1', [WALLET])
  for (const t of ['app_schedules', 'app_account_access', 'bill_orders', 'dev_usage']) await ctx.db.query(`delete from ${t} where app_id = any($1)`, [[APP, OTHER]])
  await ctx.db.query('delete from stellar_accounts where address = $1', [WALLET])
  await ctx.db.query('delete from dev_apps where id = any($1)', [[APP, OTHER]])
}

beforeAll(async () => {
  ctx = await testCtx({ BILLS_PROVIDER: 'mock', NGN_PER_USD: '1000', STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: PAYMASTER.secret(), STELLAR_DEPOSIT_SECRET: DEPOSIT.secret(), STELLAR_CASHOUT_FEE_BPS: '50', STELLAR_RPC_URL: 'http://127.0.0.1:9' })
  await migrate(ctx.db)
  app = createApp(ctx)
  await clean()
  for (const [id, k] of [[APP, KEY], [OTHER, KEY2]]) await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret, webhook_url) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, G, 'Bill test', [], hashKey(k!), 'klyro_test_bbb', 'whsec_x', HOOK])
  await ctx.db.query("insert into stellar_accounts (address, network, public_key, credential_id) values ($1, $3, $2, 'cred')", [WALLET, Buffer.alloc(33, 7), stellarNet(ctx)!.name])
})
afterAll(async () => {
  await clean()
  await app.close()
  await closeCtx(ctx)
})
beforeEach(() => {
  pay.mockReset()
  pay.mockImplementation(async () => ({ hash: `tx-${++n}-${Date.now()}`, ledger: 1, feeCharged: '0' }))
})

describe('a bill', () => {
  it('is priced, opens once for a key, and is private to its app', async () => {
    expect((await call('GET', '/bills/products?category=airtime')).json).toMatchObject({ ngnPerUsdc: 1000, items: expect.arrayContaining([expect.objectContaining({ id: 'mtn', customer: 'phone' })]) })
    const body = { productId: 'mtn', customerId: '08031234567', amountNgn: 1000, idempotencyKey: `bill-same-${Date.now()}`, customerRef: 'user_1', metadata: { a: 1 } }
    const both = await Promise.all([call('POST', '/bills', body), call('POST', '/bills', body)])
    expect(new Set(both.map((r) => r.json.bill.id)).size).toBe(1)
    const { json } = await call('POST', '/bills', body)
    expect(json).toMatchObject({ replayed: true, bill: { status: 'awaiting_payment', amountUsdc: '1.00', customerRef: 'user_1', metadata: { a: 1 } }, pay: { asset: 'USDC', amount: '1.00' }, deposit: { address: DEPOSIT.publicKey(), amount: '1.005', klyroFeeUsdc: '0.005', refundTo: G } })
    expect((await call('GET', `/bills/${json.bill.id}`, undefined, KEY2)).status).toBe(404)
    expect((await call('GET', '/bills?customerRef=user_1')).json.items).toHaveLength(1)
    expect((await call('GET', '/bills', undefined, KEY2)).json.items).toHaveLength(0)
    // The number being topped up is not on the public payment request.
    expect((await ctx.db.query('select memo from payment_requests where id = $1', [json.pay.requestId])).rows[0].memo).not.toContain('0803')
  })

  it('refuses an unknown product or customer, and a missing amount', async () => {
    expect((await bill({ productId: 'nope' })).status).toBe(404)
    expect((await bill({ amountNgn: undefined })).status).toBe(400)
    expect((await bill({ productId: 'ikeja-electric:prepaid', customerId: '00012345' })).json.code).toBe('invalid_customer')
  })

  it('paid by deposit is bought once and closes the payment request', async () => {
    const { json } = await bill({ productId: 'ikeja-electric:prepaid', customerId: '45011122233' })
    const r = await deposit(json.bill.id, 'USDC', '1.205', 'dep-a')
    expect(r).toMatchObject({ forwarded: true, note: 'overpayment sent back' })
    // 1.005 to the account that pays the provider, 0.2 back to the app.
    expect(moves()).toEqual([[DEPOSIT.publicKey(), PAYMASTER.publicKey(), 10050000n], [DEPOSIT.publicKey(), G, 2000000n]])
    const after = (await call('GET', `/bills/${json.bill.id}`)).json
    expect(after).toMatchObject({ bill: { status: 'delivered', depositTx: 'dep-a', token: expect.any(String) }, pay: null, deposit: null })
    expect((await ctx.db.query('select status from payment_requests where id = $1', [json.pay.requestId])).rows[0].status).toBe('cancelled')
    expect(await names(json.bill.id)).toEqual(['bill.delivered'])
    // The same deposit told twice, and a second deposit: nothing more is bought, the second goes back whole.
    await buyForwarded(ctx, json.bill.id, 'again')
    pay.mockClear()
    expect((await deposit(json.bill.id, 'USDC', '1.005')).forwarded).toBe(false)
    expect(moves()).toEqual([[DEPOSIT.publicKey(), G, 10050000n]])
    expect(await names(json.bill.id)).toEqual(['bill.delivered'])
  })

  it('sends back too little and other coins, and stays open', async () => {
    const { json } = await bill()
    expect((await deposit(json.bill.id, 'USDC', '1')).forwarded).toBe(false)
    expect((await deposit(json.bill.id, 'XLM', '50')).forwarded).toBe(false)
    expect(moves().map((m) => m.slice(1))).toEqual([[G, 10000000n], [G, 500000000n]])
    expect((await call('GET', `/bills/${json.bill.id}`)).json.bill.status).toBe('awaiting_payment')
  })

  it('that fails gives the app everything back, fee included', async () => {
    const { json } = await bill({ customerId: '08031234999' })
    await deposit(json.bill.id, 'USDC', '1.005')
    expect(moves()).toEqual([[DEPOSIT.publicKey(), PAYMASTER.publicKey(), 10050000n], [PAYMASTER.publicKey(), G, 10050000n]])
    expect((await call('GET', `/bills/${json.bill.id}`)).json.bill).toMatchObject({ status: 'refunded', refundTx: expect.any(String) })
    expect((await names(json.bill.id)).at(-1)).toBe('bill.refunded')
  })

  it('paid from a Klyro account has no added fee, and a refund goes to the payer', async () => {
    const ok = (await bill()).json
    await fulfilBill(ctx, ok.pay.requestId, WALLET)
    expect(pay).not.toHaveBeenCalled()
    expect(await names(ok.bill.id)).toEqual(['bill.delivered'])
    const bad = (await bill({ customerId: '08031234999' })).json
    await fulfilBill(ctx, bad.pay.requestId, WALLET)
    expect(moves()).toEqual([[PAYMASTER.publicKey(), WALLET, 10000000n]])
    // A deposit after that is not a second payment.
    pay.mockClear()
    expect((await deposit(ok.bill.id, 'USDC', '1.005')).forwarded).toBe(false)
  })

  it('can be cancelled until it is paid, and then takes no money', async () => {
    const { json } = await bill()
    expect((await call('POST', `/bills/${json.bill.id}/cancel`, undefined, KEY2)).status).toBe(404)
    expect((await call('POST', `/bills/${json.bill.id}/cancel`)).json.bill.status).toBe('cancelled')
    expect((await call('POST', `/bills/${json.bill.id}/cancel`)).status).toBe(200)
    expect(await names(json.bill.id)).toEqual(['bill.cancelled'])
    expect((await deposit(json.bill.id, 'USDC', '1.005')).forwarded).toBe(false)
    expect(await fulfilBill(ctx, json.pay.requestId, WALLET)).toBeNull()
    const paid = (await bill()).json
    await deposit(paid.bill.id, 'USDC', '1.005')
    expect((await call('POST', `/bills/${paid.bill.id}/cancel`)).json.code).toBe('not_cancellable')
  })

  it('expires unpaid, and the app hears once', async () => {
    const { json } = await bill()
    await ctx.db.query("update payment_requests set expires_at = now() - interval '15 minutes' where id = $1", [json.pay.requestId])
    await ctx.db.query("update bill_orders set expires_at = now() - interval '15 minutes' where id = $1", [json.bill.id])
    expect((await deposit(json.bill.id, 'USDC', '1.005')).forwarded).toBe(false)
    await billsTick(ctx)
    await billsTick(ctx)
    expect(await names(json.bill.id)).toEqual(['bill.expired'])
  })
})

describe('a schedule', () => {
  const ask = (over: Record<string, unknown> = {}) => ({ to: PAYEE, asset: 'USDC', amount: '5', everySecs: 604800, payments: 2, label: 'Gym', idempotencyKey: `sch-key-${++n}-${Date.now()}`, ...over })
  const open = async (over = {}) => (await call('POST', '/schedules', ask(over))).json.schedule
  const terms = { to: PAYEE, asset: 'USDC', amount: '5', everySecs: 604800 }
  const recurring = (id: string) => ctx.db.query(`insert into stellar_recurring (id, address, to_address, asset, amount, every_secs, next_at, ends_at, session_public, session_secret_enc) values ($1,$2,$3,'USDC','5',604800, now() + interval '1 hour', now() + interval '8 days', 'G', 'enc')`, [id, WALLET, PAYEE])

  it('shows its terms, is held to them, and is approved once', async () => {
    const s = await open()
    expect(s).toMatchObject({ status: 'awaiting_approval', total: '10', paid: 0 })
    expect((await call('GET', `/apps/${APP}/schedules/${s.id}`, undefined, 'none')).json.schedule).toMatchObject({ amount: '5', total: '10', payments: 2 })
    expect((await call('GET', `/apps/${OTHER}/schedules/${s.id}`)).status).toBe(404)
    await expect(approveSchedule(ctx, s.id, `rec-${s.id}`, WALLET, { ...terms, amount: '6' })).rejects.toMatchObject({ code: 'schedule_mismatch' })
    await expect(approveSchedule(ctx, s.id, `rec-${s.id}`, WALLET, { ...terms, to: WALLET })).rejects.toMatchObject({ code: 'schedule_mismatch' })
    const both = await Promise.allSettled([approveSchedule(ctx, s.id, `rec-${s.id}`, WALLET, terms), approveSchedule(ctx, s.id, `rec2-${s.id}`, WALLET, terms)])
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await names(s.id)).toEqual(['schedule.approved'])
  })

  it('reports each payment and stops after the last', async () => {
    const s = await open()
    const rec = `rec-${s.id}`
    await approveSchedule(ctx, s.id, rec, WALLET, terms)
    await recurring(rec)
    await scheduleRan(ctx, rec, { hash: 'p1' })
    await scheduleRan(ctx, rec, { error: 'Not enough USDC.' })
    expect((await call('GET', `/schedules/${s.id}`)).json.schedule).toMatchObject({ status: 'active', paid: 1, lastTx: 'p1', lastError: 'Not enough USDC.', from: WALLET })
    await scheduleRan(ctx, rec, { hash: 'p2' })
    expect(await names(s.id)).toEqual(['schedule.approved', 'schedule.paid', 'schedule.failed', 'schedule.paid', 'schedule.completed'])
    expect((await ctx.db.query('select active, session_secret_enc from stellar_recurring where id = $1', [rec])).rows[0]).toEqual({ active: false, session_secret_enc: '' })
  })

  it('stops when the app or the person cancels, and expires unapproved', async () => {
    const [a, b, c] = [await open(), await open(), await open()]
    for (const s of [a, b]) {
      await approveSchedule(ctx, s.id, `rec-${s.id}`, WALLET, terms)
      await recurring(`rec-${s.id}`)
    }
    expect((await call('POST', `/schedules/${a.id}/cancel`)).json.schedule.status).toBe('cancelled')
    expect((await ctx.db.query('select active from stellar_recurring where id = $1', [`rec-${a.id}`])).rows[0].active).toBe(false)
    await ctx.db.query('update stellar_recurring set active = false where id = $1', [`rec-${b.id}`])
    await ctx.db.query("update app_schedules set updated_at = now() - interval '2 minutes' where id = $1", [b.id])
    await ctx.db.query("update app_schedules set approve_by = now() - interval '1 minute' where id = $1", [c.id])
    await expect(approveSchedule(ctx, c.id, 'late', WALLET, terms)).rejects.toMatchObject({ code: 'schedule_closed' })
    await schedulesTick(ctx)
    expect([await names(a.id), await names(b.id), await names(c.id)]).toEqual([['schedule.approved', 'schedule.cancelled'], ['schedule.approved', 'schedule.cancelled'], ['schedule.expired']])
  })

  it('can not outlast the approval', async () => {
    expect((await call('POST', '/schedules', ask({ payments: 6 }))).json.code).toBe('schedule_too_long')
    expect((await call('POST', '/schedules', ask({ payments: 5 }))).status).toBe(201)
  })
})

describe("an account's balance and payments", () => {
  it('are refused until its owner shares them with that app, and again after they stop', async () => {
    const read = (key = KEY) => call('GET', `/accounts/${WALLET}/balance`, undefined, key)
    expect((await read()).json.code).toBe('not_shared')
    await share(ctx, WALLET, APP)
    expect((await sharedWith(ctx, WALLET)).items).toMatchObject([{ appId: APP, name: 'Bill test' }])
    expect((await read()).json).toEqual({ address: WALLET, balances: { USDC: '12.5', XLM: '0' } })
    expect((await read(KEY2)).json.code).toBe('not_shared')
    await unshare(ctx, WALLET, APP)
    expect((await read()).json.code).toBe('not_shared')
    expect((await call('GET', `/accounts/${WALLET}/history`)).json.code).toBe('not_shared')
  })

  it('on every network needs its own yes, which a later, smaller one does not undo', async () => {
    const read = (key = KEY) => call('GET', `/accounts/${WALLET}/networks`, undefined, key)
    expect((await read()).json.code).toBe('not_shared')
    await share(ctx, WALLET, APP)
    expect((await read()).json.code).toBe('networks_not_shared')
    expect((await sharedWith(ctx, WALLET)).items).toMatchObject([{ networks: false }])
    await share(ctx, WALLET, APP, true)
    await share(ctx, WALLET, APP)
    expect((await sharedWith(ctx, WALLET)).items).toMatchObject([{ networks: true }])
    const { json } = await read()
    expect(json.address).toBe(WALLET)
    expect(json.items.find((x: { id: string }) => x.id === 'stellar')).toMatchObject({ address: WALLET, balances: { USDC: '12.5', XLM: '0' } })
    expect((await read(KEY2)).json.code).toBe('not_shared')
    await unshare(ctx, WALLET, APP)
    expect((await read()).json.code).toBe('not_shared')
    // Sharing again after stopping starts from Stellar only.
    await share(ctx, WALLET, APP)
    expect((await read()).json.code).toBe('networks_not_shared')
    await unshare(ctx, WALLET, APP)
  })

  it('list money in and out by page, without private labels', async () => {
    await share(ctx, WALLET, APP)
    // The refund tested above is a payment in too.
    await ctx.db.query('delete from stellar_incoming where address = $1', [WALLET])
    await ctx.db.query('delete from stellar_events where address = $1', [WALLET])
    await ctx.db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status, at) values ($1, 'transfer', 'Sent to Ada for rent', $2, 'out1', 'confirmed', now() - interval '2 hours')`, [WALLET, JSON.stringify({ note: 'secret', effects: [{ asset: 'USDC', delta: '-3.5', counterparty: PAYEE }] })])
    await ctx.db.query(`insert into stellar_incoming (address, tx, at, asset, amount, from_address) values ($1, 'in1', now() - interval '1 hour', 'USDC', '10', $2)`, [WALLET, G])
    const first = (await call('GET', `/accounts/${WALLET}/history?limit=1`)).json
    expect(first.items).toMatchObject([{ hash: 'in1', direction: 'in', asset: 'USDC', amount: '10', counterparty: G }])
    const next = (await call('GET', `/accounts/${WALLET}/history?before=${encodeURIComponent(first.before)}`)).json
    expect(next.items).toMatchObject([{ hash: 'out1', direction: 'out', amount: '3.5', counterparty: PAYEE }])
    expect(next.before).toBeNull()
    expect(JSON.stringify(next)).not.toMatch(/Ada|secret/)
  })
})
