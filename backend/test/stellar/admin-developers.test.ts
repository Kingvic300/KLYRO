/** The admin's developer page: wallets made in a developer's apps are counted and listed under that developer only. */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Ctx } from '../../src/configuration/context'
import { browse, catalog } from '../../src/service/admin/browse'
import { transaction, transactions } from '../../src/service/admin/transactions'
import { developers } from '../../src/service/admin/developers'
import { customerBalance, stellarBalance } from '../../src/service/admin/wallet-balances'
import { whoIs } from '../../src/service/admin/who'
import { tokenRefusal } from '../../src/service/stellar/core'
import { closeCtx, testCtx } from '../helpers'

let ctx: Ctx
const APPS = ['adev_a', 'adev_b', 'adev_same1', 'adev_same2']
const WALLETS = ['CADEVONE', 'CADEVTWO', 'CADEVOLD', 'CADEVPLAIN', 'CADEVTIE']
const clean = async () => {
  await ctx.db.query(`delete from linq_customers where address = 'CADEVONE'`)
  await ctx.db.query('delete from onramp_orders where app_id = any($1)', [APPS])
  await ctx.db.query('delete from cashout_orders where app_id = any($1)', [APPS])
  await ctx.db.query('delete from payment_requests where app_id = any($1)', [APPS])
  await ctx.db.query('delete from stellar_devices where address = any($1)', [WALLETS])
  await ctx.db.query('delete from stellar_accounts where address = any($1)', [WALLETS])
  await ctx.db.query('delete from dev_apps where id = any($1)', [APPS])
}
const wallet = (address: string, app: string | null, days = 0) =>
  ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id, app_id, created_at) values ($1, 'testnet', $2, $1, $3, now() - make_interval(days => $4))`, [address, Buffer.from(address), app, days])
const label = (address: string, text: string) => ctx.db.query('insert into stellar_devices (address, public_key, credential_id, label) values ($1, $2, $1, $3)', [address, Buffer.from(address), text])

beforeAll(async () => {
  ctx = await testCtx()
  await clean()
  for (const [id, owner, name] of [['adev_a', 'CADEVOWNER1', 'Alpha pay'], ['adev_b', 'CADEVOWNER2', 'Beta pay'], ['adev_same1', 'CADEVOWNER2', 'Twin'], ['adev_same2', 'CADEVOWNER1', 'Twin']])
    await ctx.db.query(`insert into dev_apps (id, owner, name, key_hash, key_prefix, webhook_secret) values ($1, $2, $3, $1, 'klyro_live_x', 's')`, [id, owner, name])
  await wallet('CADEVONE', 'adev_a')
  await wallet('CADEVTWO', 'adev_a', 60)
  await ctx.db.query(`insert into dev_usage (app_id, day, metric, count) values ('adev_a', current_date, 'call', 7), ('adev_a', current_date - 40, 'call', 9)`)
})
afterAll(async () => {
  await clean()
  await closeCtx(ctx)
})

describe('wallets under a developer', () => {
  it('counts them, the recent ones apart, with calls for 30 days', async () => {
    const { items } = (await developers(ctx)) as unknown as { items: { owner: string; apps: { id: string; calls: { n: number }[] }[] }[] }
    const app = items.find((x) => x.owner === 'CADEVOWNER1')!.apps.find((a) => a.id === 'adev_a')!
    expect(app).toMatchObject({ wallets: 2, wallets30: 1 })
    expect(app.calls.map((c) => c.n)).toEqual([7])
  })

  it('lists them for that developer only', async () => {
    const mine = await browse(ctx, 'app_wallets', { filters: { developer: 'CADEVOWNER1' } })
    expect(mine.items.map((r) => r.address).sort()).toEqual(['CADEVONE', 'CADEVTWO'])
    expect(mine.items[0]).toMatchObject({ app: 'Alpha pay' })
    expect((await browse(ctx, 'app_wallets', { filters: { developer: 'CADEVOWNER2' } })).total).toBe(0)
  })

  it('names a wallet by what the person typed at sign-up, never by a name Klyro filled in', async () => {
    await label('CADEVONE', 'Thevine')
    await label('CADEVTWO', 'Klyro (Alpha pay)')
    const users = async (q: string) => (await browse(ctx, 'users', { q })).items.map((r) => [r.address, r.wallet_name])
    expect(await users('CADEVONE')).toEqual([['CADEVONE', 'Thevine']])
    expect(await users('CADEVTWO')).toEqual([['CADEVTWO', null]])
    expect(await users('thevine')).toContainEqual(['CADEVONE', 'Thevine'])
    expect((await browse(ctx, 'app_wallets', { filters: { developer: 'CADEVOWNER1' } })).items.find((r) => r.address === 'CADEVONE')).toMatchObject({ wallet_name: 'Thevine' })
  })

  it('finds older wallets by their first passkey, unless two apps share the name', async () => {
    await wallet('CADEVOLD', null)
    await label('CADEVOLD', 'Klyro (Beta pay)')
    await wallet('CADEVPLAIN', null)
    await label('CADEVPLAIN', 'My phone')
    await wallet('CADEVTIE', null)
    await label('CADEVTIE', 'Klyro (Twin)')
    const sql = readFileSync(new URL('../../migrations/100_wallet_app.sql', import.meta.url), 'utf8')
    await ctx.db.query(sql.slice(sql.indexOf('update stellar_accounts')))
    const { rows } = await ctx.db.query('select address, app_id from stellar_accounts where address = any($1) order by address', [WALLETS])
    expect(Object.fromEntries(rows.map((r) => [r.address, r.app_id]))).toEqual({ CADEVONE: 'adev_a', CADEVTWO: 'adev_a', CADEVOLD: 'adev_b', CADEVPLAIN: null, CADEVTIE: null })
  })
})

describe('customers under a developer', () => {
  const order = (id: string, app: string, ref: string, status: string, ngn: string) =>
    ctx.db.query(`insert into onramp_orders (id, address, network, customer_ref, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, status, app_id, app_customer_ref)
      values ($1, 'CADEVPAY', 'testnet', 'x', '5', '0', '5', $5, '1500', 'Bank', '0000000000', 'Name', now(), $4, $2, $3)`, [id, app, ref, status, ngn])
  beforeAll(async () => {
    // The same reference in two apps is two people.
    for (const [app, ref, ok] of [['adev_a', 'u1', true], ['adev_a', 'u2', false], ['adev_b', 'u1', true]] as const)
      await ctx.db.query(`insert into connect_naira_customers (app_id, customer_ref, linq_ref, first_name, last_name, email, phone, verified_at) values ($1, $2, $1 || $2, 'Test', $2, 't@example.com', '08000000000', case when $3 then now() end)`, [app, ref, ok])
    await order('adev_o1', 'adev_a', 'u1', 'delivered', '7500')
    await order('adev_o2', 'adev_a', 'u1', 'expired', '3000')
    await order('adev_o3', 'adev_b', 'u1', 'delivered', '9000')
  })

  it('shows the check, the orders and only completed naira, for that developer only', async () => {
    const { items, total } = await browse(ctx, 'connect_customers', { filters: { developer: 'CADEVOWNER1' } })
    expect(total).toBe(2)
    expect(items.find((c) => c.customer_ref === 'u1')).toMatchObject({ app: 'Alpha pay', orders: 2, completed_ngn: '7500' })
    const other = items.find((c) => c.customer_ref === 'u2')!
    expect(other).toMatchObject({ orders: 0, completed_ngn: '0' })
    expect(other.verified_at).toBeNull()
  })

  it('lists one customer’s orders and nobody else’s', async () => {
    const t = await transactions(ctx, { app: 'adev_a', customer: 'u1' })
    expect(t.items.map((o) => o.id).sort()).toEqual(['adev_o1', 'adev_o2'])
    expect((await transactions(ctx, { app: 'adev_a', customer: 'u2' })).total).toBe(0)
  })

  it('says who each order is for: the app’s customer, not the address the app is paid at', async () => {
    const t = await transactions(ctx, { app: 'adev_a', customer: 'u1' })
    expect(new Set(t.items.map((o) => o.who))).toEqual(new Set(['Test u1, through Alpha pay']))
    const row = (await browse(ctx, 'onramp', { id: 'adev_o1' })).items[0]
    expect(row).toMatchObject({ who: 'Test u1, through Alpha pay' })
    expect(Object.keys(row).indexOf('who')).toBe(Object.keys(row).indexOf('address') - 1)
    expect(catalog().find((c) => c.key === 'onramp')!.columns).toContain('who')
    expect((await transaction(ctx, 'purchase', 'adev_o1')).summary.who).toBe('Test u1, through Alpha pay')
  })

  it('names a wallet’s own records by the person', async () => {
    expect(await whoIs(ctx, [{ address: 'CADEVONE' }, { address: 'GELSEWHERE' }, {}])).toEqual(['Thevine', 'Not a Klyro wallet', null])
    expect((await browse(ctx, 'devices', { address: 'CADEVONE' })).items[0]).toMatchObject({ who: 'Thevine' })
  })
})

describe('a customer’s balance', () => {
  it('says what was paid to the app, not the customer, and counts only delivered orders of that customer', async () => {
    const b = await customerBalance(ctx, 'adev_a', 'u1')
    expect(b).toEqual({ app: 'Alpha pay', wallets: [], paidToApp: { orders: 1, usdc: '5' }, sentTo: [] })
    expect((await customerBalance(ctx, 'adev_a', 'u2')).paidToApp).toEqual({ orders: 0, usdc: '0' })
    await expect(customerBalance(ctx, 'adev_a', 'nobody')).rejects.toThrow('No such customer')
  })

  it('marks such an order as paid to the app, and only once it is delivered', async () => {
    const t = await transactions(ctx, { app: 'adev_a', customer: 'u1' })
    expect(Object.fromEntries(t.items.map((o) => [o.id, o.info.paid_to_app]))).toEqual({ adev_o1: 'Alpha pay', adev_o2: null })
    expect((await transaction(ctx, 'purchase', 'adev_o1')).summary.info.paid_to_app).toBe('Alpha pay')
  })

  it('shows the address the app gave when the money went there', async () => {
    const sui = `0x${'ab'.repeat(32)}`
    await ctx.db.query(`update onramp_orders set dest_asset = 'sui-usdc', dest_chain = 'sui', dest_symbol = 'USDC', dest_recipient = $1, settle_address = '0x1' where id = 'adev_o3'`, [sui])
    const b = await customerBalance(ctx, 'adev_b', 'u1')
    expect(b.paidToApp.orders).toBe(0)
    expect(b.sentTo).toMatchObject([{ orders: 1, name: 'Sui', address: sui }])
    expect((await transactions(ctx, { app: 'adev_b', customer: 'u1' })).items[0].info.paid_to_app).toBeNull()
    // The bridge was never paid, so the USDC went to the app after all.
    await ctx.db.query(`update onramp_orders set settle_address = null where id = 'adev_o3'`)
    expect((await customerBalance(ctx, 'adev_b', 'u1')).paidToApp).toEqual({ orders: 1, usdc: '5' })
  })

  it('finds their own Klyro wallet when the same person has one', async () => {
    await ctx.db.query(`insert into linq_customers (address, customer_ref, first_name, last_name, email, phone, verified_at) values ('CADEVONE', 'adev_au1', 'Test', 'u1', 't@example.com', '08000000000', now())`)
    expect((await customerBalance(ctx, 'adev_a', 'u1')).wallets.map((w) => w.address)).toEqual(['CADEVONE'])
    expect((await customerBalance(ctx, 'adev_a', 'u2')).wallets).toEqual([])
  })

  it('refuses to look up what is not a Stellar address', async () => {
    await expect(stellarBalance(ctx, 'CADEVONE')).rejects.toThrow('not a Stellar address')
  })
})

describe('what an order that ran out of time says', () => {
  it('gives the reason, and that no money moved', async () => {
    await ctx.db.query(`insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, status, app_id) values ('adev_c1', 'CADEVOWNER1', 'testnet', '1000', '0.69', '1469.67', '100004', 'OPay', '0000', 'TEST', 'G', now(), 'expired', 'adev_a')`)
    expect((await transaction(ctx, 'cashout', 'adev_c1')).summary).toMatchObject({ who: 'A customer, through Alpha pay', note: 'The app never sent the USDC for it, so it ran out of time. No money moved.' })
  })
})

describe('what developers earned Klyro', () => {
  it('adds up fees on their payments and orders, less those given back, per app and coin', async () => {
    const j = async (key: string, id: string, fee: string) => {
      // The books are append-only, so a second run on the same database finds these already there.
      const { rows } = await ctx.db.query(`insert into ledger_journals (key, source, source_id, step, memo) values ($1, 'onramp', $2, $1, 'test') on conflict (key) do nothing returning id`, [key, id])
      if (!rows[0]) return
      await ctx.db.query(`insert into ledger_postings (journal_id, account, currency, amount) values ($1, 'klyro:fees', 'USDC', $2), ($1, 'user:test', 'USDC', -$2::numeric)`, [rows[0].id, fee])
    }
    await j('adev-fee-1', 'adev_o1', '0.05')
    await j('adev-fee-2', 'adev_o2', '0.02')
    await j('adev-fee-3', 'adev_o2', '-0.02')
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, status, paid_at, app_id, klyro_fee) values ('adev_p1', 'testnet', 'CADEVOWNER1', 'USDC', '2', 'adevm1', 'paid', now(), 'adev_a', '0.01')`)
    const { items } = (await developers(ctx)) as unknown as { items: { apps: { id: string; earned: unknown[] }[] }[] }
    const apps = items.flatMap((x) => x.apps)
    expect(apps.find((a) => a.id === 'adev_a')!.earned).toEqual([{ asset: 'USDC', total: '0.06', recent: '0.06' }])
    expect(apps.find((a) => a.id === 'adev_b')!.earned).toEqual([])
  })
})

describe('a refused send from the deposit account', () => {
  it('says why in words, and only when nothing was sent', () => {
    const m = (n: number) => `simulation failed: HostError: Error(Contract, #${n})`
    expect(tokenRefusal(m(14), 'XLM', '0.5000000')).toMatch(/^Not sent: that account does not exist.*0\.5 XLM is too little.*1 XLM/)
    expect(tokenRefusal(m(13), 'USDC', '2')).toMatch(/cannot hold USDC/)
    expect(tokenRefusal('transaction abc ended as FAILED Error(Contract, #14)', 'XLM', '1')).toBeNull()
    expect(tokenRefusal('fetch failed', 'XLM', '1')).toBeNull()
  })
})
