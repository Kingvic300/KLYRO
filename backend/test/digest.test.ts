import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Ctx } from '../src/configuration/context'
import { MemoryProvider } from '../src/gateway/email'
import { digestData, digestTick } from '../src/service/admin/digest'
import { closeCtx, testCtx } from './helpers'

let ctx: Ctx
let mail: MemoryProvider
beforeAll(async () => {
  mail = new MemoryProvider()
  ctx = await testCtx({ STAFF_EMAILS: 'boss@example.com', DIGEST_HOUR_UTC: '0' }, { email: mail })
  await ctx.redis.flushdb()
  await ctx.db.query(`insert into stellar_events (address, kind, title, status) values ('CDIGEST', 'transfer', 't', 'confirmed'), ('CDIGEST', 'transfer', 't', 'confirmed'), ('CDIGEST', 'transfer', 't', 'failed')`)
  await ctx.db.query(`insert into staff_emails (email) values ('ops@example.com') on conflict do nothing`)
})
afterAll(async () => {
  await ctx.db.query(`delete from stellar_events where address = 'CDIGEST'`)
  await ctx.db.query(`delete from staff_emails where email = 'ops@example.com'`)
  await closeCtx(ctx)
})

describe('daily summary', () => {
  it('counts the last day by outcome and chain', async () => {
    const d = await digestData(ctx, '2026-01-01')
    expect(d.total).toBeGreaterThanOrEqual(3)
    expect(d.failed).toBeGreaterThanOrEqual(1)
    expect(d.byChain.find((c) => c.chain === 'stellar')?.n).toBeGreaterThanOrEqual(3)
  })

  it('goes to every staff address once a day, and not again', async () => {
    expect(await digestTick(ctx)).toMatchObject({ sent: 2 })
    expect(mail.sent.map((m) => m.to).sort()).toEqual(['boss@example.com', 'ops@example.com'])
    expect(mail.sent[0]!.subject).toMatch(/transaction/)
    expect(await digestTick(ctx)).toBeNull()
    expect(mail.sent).toHaveLength(2)
  })

  it('is tried again when nobody could be reached', async () => {
    await ctx.redis.flushdb()
    mail.sent = []
    mail.fail = 2
    expect(await digestTick(ctx)).toMatchObject({ sent: 0 })
    expect(await digestTick(ctx)).toMatchObject({ sent: 2 })
  })
})

import { fellFast } from '../src/service/admin/evm-watch'
describe('paymaster watch', () => {
  it('tells a drain from ordinary sends', () => {
    const eth = 10n ** 18n
    expect(fellFast(eth / 100n, eth / 100n - 10n ** 13n)).toBe(false) // cents of gas
    expect(fellFast(eth / 100n, eth / 100n - 5n * 10n ** 15n)).toBe(true) // half of it gone
    expect(fellFast(eth / 100n, eth / 100n + 1n)).toBe(false) // a top-up
    expect(fellFast(0n, 0n)).toBe(false)
  })
})
