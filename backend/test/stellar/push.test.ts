import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import webpush from 'web-push'
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'
import { checkEndpoint, pushTo, tellLanded, removePushSubscription, savePushSubscription } from '../../src/service/stellar/push'
import type { Ctx } from '../../src/configuration/context'

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const keys = webpush.generateVAPIDKeys()
const log = { warn: vi.fn() }
const ctx = { db, log, cfg: { WEB_PUSH_PUBLIC_KEY: keys.publicKey, WEB_PUSH_PRIVATE_KEY: keys.privateKey, CORS_ALLOWED_ORIGINS: ['https://klyro.test'] } } as unknown as Ctx
const A = 'CPUSHTESTADDRESS'
const sub = (n: number, host = 'fcm.googleapis.com') => ({ endpoint: `https://${host}/fcm/send/x${n}`, p256dh: 'B'.repeat(87), auth: 'a'.repeat(22), device: 'Chrome on Android' })

beforeAll(async () => {
  await migrate(db)
  await db.query('delete from stellar_push_subscriptions where address = $1', [A])
})
afterAll(async () => {
  await db.query('delete from stellar_push_subscriptions where address = $1', [A])
  await db.end()
})

describe('approval push', () => {
  it('accepts only real push services', () => {
    expect(() => checkEndpoint('https://fcm.googleapis.com/fcm/send/abc')).not.toThrow()
    expect(() => checkEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).not.toThrow()
    expect(() => checkEndpoint('https://web.push.apple.com/abc')).not.toThrow()
    expect(() => checkEndpoint('https://169.254.169.254/latest')).toThrow()
    expect(() => checkEndpoint('https://evil.com/fcm.googleapis.com')).toThrow()
    expect(() => checkEndpoint('http://fcm.googleapis.com/x')).toThrow()
  })

  it('keeps the newest 10 browsers per wallet', async () => {
    for (let i = 0; i < 12; i++) await savePushSubscription(ctx, A, sub(i))
    const { rows } = await db.query('select endpoint from stellar_push_subscriptions where address = $1', [A])
    expect(rows).toHaveLength(10)
    expect(rows.map((r) => r.endpoint)).not.toContain(sub(0).endpoint)
  })

  it('sends to every browser and drops the ones that are gone', async () => {
    const send = vi.spyOn(webpush, 'sendNotification').mockImplementation(async (s) => {
      if (s.endpoint.endsWith('x11')) throw Object.assign(new Error('gone'), { statusCode: 410 })
      return { statusCode: 201, body: '', headers: {} }
    })
    await pushTo(ctx, A, { title: 'Approve in Klyro', body: 'Swap 10 XLM for USDC', url: '/app?approve=abc', tag: 'approve-abc', ttl: 120 })
    expect(send).toHaveBeenCalledTimes(10)
    expect(JSON.parse(String(send.mock.calls[0][1]))).toMatchObject({ url: '/app?approve=abc' })
    const { rows } = await db.query('select endpoint from stellar_push_subscriptions where address = $1', [A])
    expect(rows.map((r) => r.endpoint)).not.toContain(sub(11).endpoint)
    expect(rows).toHaveLength(9)
    await removePushSubscription(ctx, A, sub(10).endpoint)
    expect((await db.query('select 1 from stellar_push_subscriptions where address = $1', [A])).rows).toHaveLength(8)
  })

  it('says once per order that a swap landed, and never throws', async () => {
    const send = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} })
    send.mockClear()
    await savePushSubscription(ctx, A, sub(20))
    await tellLanded(ctx, A, { id: 'cb_1', title: '10 USDC landed', body: 'Your MON is now USDC in your balance.' })
    expect(JSON.parse(String(send.mock.calls[0]![1]))).toMatchObject({ title: '10 USDC landed', tag: 'landed-cb_1', url: '/app/history' })
    await expect(tellLanded({ ...ctx, db: { query: () => Promise.reject(new Error('down')) } } as never, A, { id: 'x', title: '', body: '' })).resolves.toBeUndefined()
  })
})
