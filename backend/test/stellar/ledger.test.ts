/** The ledger: what each order books, and the database rules that keep the books honest. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { amount, balances, deriveBill, deriveCashout, deriveOnramp, ledgerTick, reconcile, trail, units, type Journal } from '../../src/service/ledger/ledger'

/** Every journal must balance per currency. */
const balanced = (js: Journal[]) =>
  js.every((j) => {
    const by = new Map<string, bigint>()
    for (const p of j.postings) by.set(p.currency, (by.get(p.currency) ?? 0n) + p.units)
    return [...by.values()].every((v) => v === 0n)
  })
/** Net per account after all journals, as decimal strings, zeros left out. */
const net = (js: Journal[]) => {
  const m = new Map<string, bigint>()
  for (const j of js) for (const p of j.postings) m.set(`${p.account} ${p.currency}`, (m.get(`${p.account} ${p.currency}`) ?? 0n) + p.units)
  return Object.fromEntries([...m].filter(([, v]) => v !== 0n).map(([k, v]) => [k, amount(v)]))
}

const U = 'GUSER'
const cash = { id: 'co1', address: U, amount_usdc: '50', fee_usdc: '0.5', amount_ngn: '75000', bank_name: 'GTBank', account_last4: '4821', refund_amount: null, refund_from_tx: null, refund_tx: null, paid_ngn: null }

describe('amounts', () => {
  it('round-trips decimal strings without floats', () => {
    expect(units('12.5')).toBe(125_000_000n)
    expect(amount(units('0.0000001'))).toBe('0.0000001')
    expect(amount(-units('3'))).toBe('-3')
    expect(amount(units('75000'))).toBe('75000')
  })
})

describe('what a cash-out books', () => {
  it('books nothing until the money moves', () => {
    expect(deriveCashout({ ...cash, status: 'awaiting_deposit', deposit_tx: null })).toEqual([])
    expect(deriveCashout({ ...cash, status: 'awaiting_deposit', deposit_tx: 'sending' })).toEqual([])
  })
  it('a paid-out cash-out: the user paid, Klyro kept its fee, the bank got naira', () => {
    const js = deriveCashout({ ...cash, status: 'success', deposit_tx: 'dep', paid_ngn: '74990' })
    expect(js.map((j) => j.step)).toEqual(['paid', 'fee', 'deposited', 'paid_out'])
    expect(balanced(js)).toBe(true)
    expect(net(js)).toEqual({ [`user:${U} USDC`]: '-50.5', 'klyro:fees USDC': '0.5', 'fx:linq USDC': '50', 'fx:linq NGN': '-74990', 'bank:external NGN': '74990' })
  })
  it('a failed payout Linq refunded: the user gets everything back, Linq keeps what it kept', () => {
    const refunding = deriveCashout({ ...cash, status: 'refunding', deposit_tx: 'dep', refund_from_tx: 'back', refund_amount: '49.9' })
    const refunded = deriveCashout({ ...cash, status: 'refunded', deposit_tx: 'dep', refund_from_tx: 'back', refund_amount: '50.4', refund_tx: 'pay' })
    // The step booked while refunding is the same journal once refunded: same key, same postings.
    expect(refunded.find((j) => j.step === 'returned')).toEqual(refunding.find((j) => j.step === 'returned'))
    expect(balanced(refunded)).toBe(true)
    expect(net(refunded)).toEqual({ [`user:${U} USDC`]: '-0.1', 'expense:linq USDC': '0.1' })
  })
  it('a Paycrest-era payout refunded from Base by CCTP: the user gets everything back, nothing left at Linq', () => {
    const js = deriveCashout({ ...cash, status: 'refunded', deposit_tx: 'dep', refund_bridge_tx: '0xburn', refund_amount: '50.5', refund_tx: 'mint' })
    expect(js.map((j) => j.step)).toEqual(['paid', 'fee', 'deposited', 'returned', 'fee_reversed', 'refunded'])
    expect(balanced(js)).toBe(true)
    expect(net(js)).toEqual({})
    // Less came back than was sent: the difference is what the route cost.
    const short = deriveCashout({ ...cash, status: 'refunded', deposit_tx: 'dep', refund_bridge_tx: '0xburn', refund_amount: '50.4', refund_tx: 'mint' })
    expect(net(short)).toEqual({ [`user:${U} USDC`]: '-0.1', 'expense:cctp USDC': '0.1' })
  })
  it('paid but never forwarded: in and straight back out', () => {
    const js = deriveCashout({ ...cash, status: 'refunded', deposit_tx: null, refund_amount: '50.5', refund_tx: 'pay' })
    expect(js.map((j) => j.step)).toEqual(['paid', 'refunded'])
    expect(net(js)).toEqual({})
  })
})

describe('what a naira purchase books', () => {
  const buy = { id: 'on1', address: U, amount_usdc: '33', fee_usdc: '0.33', deliver_usdc: '32.67', amount_ngn: '50000', received_tx: null, delivered_tx: null }
  it('books the naira in once Linq’s USDC reaches Klyro, and the delivery once it is sent', () => {
    expect(deriveOnramp({ ...buy, status: 'processing' })).toEqual([])
    const js = deriveOnramp({ ...buy, status: 'delivered', received_tx: 'in', delivered_tx: 'out' })
    expect(js.map((j) => j.step)).toEqual(['naira_in', 'fee', 'delivered'])
    expect(balanced(js)).toBe(true)
    expect(net(js)).toEqual({ 'bank:external NGN': '-50000', 'fx:linq NGN': '50000', 'fx:linq USDC': '-33', 'klyro:fees USDC': '0.33', [`user:${U} USDC`]: '32.67' })
  })
  it('books an XLM purchase in XLM', () => {
    const js = deriveOnramp({ ...buy, asset: 'XLM', status: 'delivered', received_tx: 'in', delivered_tx: 'out' })
    expect(js.flatMap((j) => j.postings.map((p) => p.currency))).not.toContain('USDC')
  })
})

describe('what a bill books', () => {
  const bill = { id: 'b1', address: U, paid_by: U, amount_usdc: '1.34', product_name: 'MTN airtime', customer_id: '0803', refund_tx: null }
  it('paid then delivered, or paid then refunded', () => {
    expect(net(deriveBill({ ...bill, status: 'delivered' }))).toEqual({ [`user:${U} USDC`]: '-1.34', 'bills:provider USDC': '1.34' })
    expect(net(deriveBill({ ...bill, status: 'refunded', refund_tx: 'r' }))).toEqual({})
  })
  it('a failed bill whose refund did not go out leaves the money with Klyro', () => {
    expect(net(deriveBill({ ...bill, status: 'failed' }))).toEqual({ [`user:${U} USDC`]: '-1.34', 'klyro:settlement USDC': '1.34' })
  })
})

describe('the ledger in the database', () => {
  let ctx: Ctx
  const id = `t${Date.now()}`
  beforeAll(async () => {
    ctx = await testCtx()
    await ctx.db.query('delete from ledger_outbox')
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  const insertCashout = (oid: string) =>
    ctx.db.query(
      `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, fee_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline)
       values ($1, 'GLEDGER', 'mainnet', '75000', '50', '0.5', '1500', '058', 'GTBank', '4821', 'ADA OBI', 'GLINQ', now() + interval '10 minutes')`,
      [oid],
    )

  it('queues an order on every change and posts each step once', async () => {
    await insertCashout(id)
    expect((await ctx.db.query('select 1 from ledger_outbox where source = $1 and source_id = $2', ['cashout', id])).rowCount).toBe(1)
    await ledgerTick(ctx)
    expect(await trail(ctx, 'cashout', id)).toEqual([])

    await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = 'dep1' where id = $1`, [id])
    await ledgerTick(ctx)
    await ctx.db.query(`update cashout_orders set status = 'success', paid_ngn = '75000' where id = $1`, [id])
    await ledgerTick(ctx)
    // Replaying changes nothing.
    await ctx.db.query(`update cashout_orders set updated_at = now() where id = $1`, [id])
    await ledgerTick(ctx)
    const t = await trail(ctx, 'cashout', id)
    expect(t.map((j) => j.step)).toEqual(['paid', 'fee', 'deposited', 'paid_out'])
    expect((await ctx.db.query('select 1 from ledger_outbox')).rowCount).toBe(0)
  })

  it('never changes or deletes a posting', async () => {
    await expect(ctx.db.query(`update ledger_postings set amount = 1 where journal_id in (select id from ledger_journals where source_id = $1)`, [id])).rejects.toThrow(/append-only/)
    await expect(ctx.db.query(`delete from ledger_journals where source_id = $1`, [id])).rejects.toThrow(/append-only/)
  })

  it('refuses a journal that does not balance', async () => {
    const c = await ctx.db.connect()
    try {
      await c.query('begin')
      const j = await c.query(`insert into ledger_journals (key, source, source_id, step, memo) values ($1, 'bill', 'x', 'bad', 'bad') returning id`, [`bad:${id}`])
      await c.query(`insert into ledger_postings (journal_id, account, currency, amount) values ($1, 'a', 'USDC', 1), ($1, 'b', 'USDC', -0.9)`, [j.rows[0].id])
      await expect(c.query('commit')).rejects.toThrow(/does not balance/)
    } finally {
      await c.query('rollback').catch(() => {})
      c.release()
    }
  })

  it('reconciles: a paid-out cash-out is clean, a failed refund is flagged', async () => {
    const stuck = `${id}-stuck`
    await insertCashout(stuck)
    await ctx.db.query(`update cashout_orders set status = 'deposited', deposit_tx = 'dep2' where id = $1`, [stuck])
    await ctx.db.query(`update cashout_orders set status = 'failed', error = 'no refund arrived within a day' where id = $1`, [stuck])
    await ledgerTick(ctx)
    const r = await reconcile(ctx)
    const mine = r.discrepancies.filter((d) => d.id === id || d.id === stuck)
    expect(mine).toEqual([{ kind: 'left_at_linq', source: 'cashout', id: stuck, detail: 'failed cashout still has 50 USDC in linq:offramp' }])
    expect((await balances(ctx)).find((b) => b.account === 'klyro:fees')).toBeTruthy()
  })
})
