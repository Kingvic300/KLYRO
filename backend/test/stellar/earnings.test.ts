/** Klyro's earnings: every kind of fee counted once, refunds taken off, assets kept apart. */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { earnings } from '../../src/service/admin/earnings'

let ctx: Ctx
const id = Math.random().toString(36).slice(2)
beforeAll(async () => {
  ctx = await testCtx()
})
afterAll(() => closeCtx(ctx))

const of = (e: Awaited<ReturnType<typeof earnings>>, source: string, asset: string) => Number(e.sources.find((s) => s.source === source && s.asset === asset)?.total ?? 0)

it('adds up each fee where it was made', async () => {
  const before = await earnings(ctx, 30)
  const book = async (step: string, fee: string) => {
    const c = await ctx.db.connect()
    try {
      await c.query('begin')
      const { rows } = await c.query(`insert into ledger_journals (key, source, source_id, step, memo) values ($1, 'cashout', $2, $3, 'test') returning id`, [`cashout:${id}:${step}`, id, step])
      await c.query(`insert into ledger_postings (journal_id, account, currency, amount) values ($1, 'klyro:fees', 'USDC', $2::numeric), ($1, 'user:x', 'USDC', -($2::numeric))`, [rows[0].id, fee])
      await c.query('commit')
    } finally {
      c.release()
    }
  }
  await book('fee', '0.5')
  await book('fee_reversed', '-0.2')
  await ctx.db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status) values ('CTEST', 'swap', 'Swap', $1, $2, 'confirmed'), ('CTEST', 'swap', 'Swap', $1, null, 'failed')`, [JSON.stringify({ action: { from: 'XLM' }, swapFee: '0.02' }), `tx${id}`])
  const e = await earnings(ctx, 30)
  expect(of(e, 'cashout', 'USDC') - of(before, 'cashout', 'USDC')).toBeCloseTo(0.3, 7)
  expect(of(e, 'swap', 'XLM') - of(before, 'swap', 'XLM')).toBeCloseTo(0.02, 7)
  expect(e.history.find((h) => h.tx === `tx${id}`)).toMatchObject({ source: 'swap', asset: 'XLM', amount: '0.02' })
  expect(e.series).toHaveLength(30)
  const sum = (k: 'usdc' | 'xlm') => e.series.reduce((t, s) => t + Number(s[k]), 0)
  expect(sum('usdc')).toBeCloseTo(Number(e.totals.find((t) => t.asset === 'USDC')!.period), 6)
  expect(sum('xlm')).toBeCloseTo(Number(e.totals.find((t) => t.asset === 'XLM')!.period), 6)
})
