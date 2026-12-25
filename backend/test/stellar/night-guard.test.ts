/** Night guard: the hours, one total for the whole night, changes that wait, and payments put off to the morning. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Api, closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'

const price = vi.hoisted(() => ({ usd: 0.25 as number | null }))
vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async () => price.usd }))
const { cancelHeld, holdPayment, nightAt, nightGuard, nightRisk, nightTick, setNightGuard, settleHeld, surelyRefused, takeNight } = await import('../../src/service/stellar/night-guard')

const MUM = Keypair.random().publicKey()
const pay = (amount: string, asset = 'USDC') => ({ type: 'transfer' as const, asset, to: MUM, amount })
const utc = (d = new Date()) => d.getUTCHours() * 60 + d.getUTCMinutes()
/** Hours that hold now, and hours that do not. */
const NIGHT = () => ({ on: true, startMin: (utc() + 1440 - 60) % 1440, endMin: (utc() + 120) % 1440, tz: 'UTC', limitUsd: '50' })
const DAY = () => ({ on: true, startMin: (utc() + 120) % 1440, endMin: (utc() + 240) % 1440, tz: 'UTC', limitUsd: '50' })

describe('night guard hours', () => {
  const lagos = { startMin: 23 * 60, endMin: 6 * 60, tz: 'Africa/Lagos' } // UTC+1
  it('covers midnight, in the owner’s time zone', () => {
    const at = (iso: string) => nightAt(lagos, new Date(iso))
    expect(at('2026-12-25T21:59:00Z').inside).toBe(false)
    expect(at('2026-12-25T22:00:00Z')).toEqual({ inside: true, endsAt: new Date('2026-12-26T05:00:00Z'), night: '2026-12-26' })
    expect(at('2026-12-26T04:59:30Z')).toEqual({ inside: true, endsAt: new Date('2026-12-26T05:00:00Z'), night: '2026-12-26' })
    expect(at('2026-12-26T05:00:00Z').inside).toBe(false)
  })
  it('only calls a payment refused when it certainly did not go out', () => {
    expect(surelyRefused('transaction abc ended as FAILED')).toBe(true)
    expect(surelyRefused('transaction abc ended as NOT_FOUND')).toBe(false)
    expect(surelyRefused('fetch failed')).toBe(false)
  })
})

describe('night guard', () => {
  let ctx: Ctx
  let me = ''
  beforeAll(async () => {
    ctx = await testCtx()
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(() => {
    me = Keypair.random().publicKey()
    price.usd = 0.25
  })

  it('does nothing until it is turned on, or by day', async () => {
    expect(await nightRisk(ctx, me, pay('5000'))).toBeNull()
    await setNightGuard(ctx, me, DAY())
    expect(await nightRisk(ctx, me, pay('5000'))).toBeNull()
    await takeNight(ctx, me, pay('5000'))
  })

  it('counts the whole night, across coins, not each payment', async () => {
    await setNightGuard(ctx, me, NIGHT())
    await takeNight(ctx, me, pay('30'))
    expect((await nightRisk(ctx, me, pay('20.01')))?.code).toBe('night_guard')
    await takeNight(ctx, me, pay('40', 'XLM')) // $10
    await expect(takeNight(ctx, me, pay('10.01'))).rejects.toMatchObject({ code: 'night_guard', status: 403 })
    await takeNight(ctx, me, pay('10'))
    expect((await nightGuard(ctx, me)).tonight?.spentUsd).toBe('50.00')
  })

  it('lets only what fits through when payments are sent together', async () => {
    await setNightGuard(ctx, me, NIGHT())
    const r = await Promise.allSettled(Array.from({ length: 8 }, () => takeNight(ctx, me, pay('20'))))
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(2)
  })

  it('gives back a payment the network refused', async () => {
    await setNightGuard(ctx, me, NIGHT())
    const back = await takeNight(ctx, me, pay('50'))
    await back()
    await takeNight(ctx, me, pay('50'))
  })

  it('refuses new keys and approvals, and coins with no price, but not swaps or locking', async () => {
    await setNightGuard(ctx, me, NIGHT())
    const key = { type: 'create_session' as const, sessionKey: MUM, asset: 'USDC', limit: '1', expiresAt: 1 }
    expect((await nightRisk(ctx, me, key as never))?.level).toBe('block')
    await expect(takeNight(ctx, me, key as never)).rejects.toMatchObject({ code: 'night_guard' })
    price.usd = null
    expect((await nightRisk(ctx, me, pay('1', 'XLM')))?.explain).toMatch(/can’t work out/)
    expect(await nightRisk(ctx, me, { type: 'lock' })).toBeNull()
    expect(await nightRisk(ctx, me, { type: 'swap', from: 'USDC', to: 'XLM', amount: '900', minOut: '1', deadline: 1 })).toBeNull()
  })

  it('cannot be turned off or loosened during the night', async () => {
    const s = NIGHT()
    await setNightGuard(ctx, me, s)
    const g = await setNightGuard(ctx, me, { ...s, on: false })
    expect([g.settings?.on, g.pending?.on]).toEqual([true, false])
    await expect(takeNight(ctx, me, pay('51'))).rejects.toMatchObject({ code: 'night_guard' })
    // Dropped by sending the current settings; applied once the night is over.
    expect((await setNightGuard(ctx, me, s)).pending).toBeNull()
    await setNightGuard(ctx, me, { ...s, limitUsd: '500' })
    await ctx.db.query(`update night_guards set pending_at = now() - interval '1 minute' where address = $1`, [me])
    const after = await nightGuard(ctx, me)
    expect([after.settings?.limitUsd, after.pending]).toEqual(['500.00', null])
  })

  it('keeps a payment for the morning, reminds once, and closes it when sent or cancelled', async () => {
    await expect(holdPayment(ctx, me, { asset: 'USDC', to: MUM, amount: '80' })).rejects.toMatchObject({ code: 'night_over' })
    await setNightGuard(ctx, me, NIGHT())
    const a = await holdPayment(ctx, me, { asset: 'USDC', to: MUM, amount: '80' })
    const b = await holdPayment(ctx, me, { asset: 'USDC', to: MUM, amount: '90' })
    await expect(cancelHeld(ctx, MUM, b.id)).rejects.toMatchObject({ status: 404 })
    await cancelHeld(ctx, me, b.id)
    await ctx.db.query(`update night_held set release_at = now() - interval '1 minute' where address = $1`, [me])
    await nightTick(ctx)
    expect((await nightGuard(ctx, me)).held).toMatchObject([{ id: a.id, status: 'ready' }])
    await settleHeld(ctx, me, pay('80'))
    expect((await nightGuard(ctx, me)).held).toEqual([])
  })

  it('needs a signed-in wallet', async () => {
    const api = new Api(createApp(ctx))
    const p = `/v1/stellar/accounts/${me}/night-guard`
    for (const [m, path] of [['GET', p], ['PUT', p], ['POST', `${p}/held`], ['DELETE', `${p}/held/x`]] as const) expect((await api.req(m, path, m === 'GET' ? undefined : {})).status, m).toBe(401)
  })
})
