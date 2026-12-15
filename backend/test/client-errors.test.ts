import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { parse } from '../src/data/log-sink'
import { closeCtx, testCtx } from './helpers'

let ctx: Ctx
let app: ReturnType<typeof createApp>
beforeAll(async () => {
  ctx = await testCtx()
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

const send = (body: unknown) => app.request('/v1/client-errors', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('browser errors', () => {
  it('are taken without a session, checked, and limited', async () => {
    expect((await send({ message: 'TypeError: x is undefined', path: '/app' })).status).toBe(204)
    expect((await send({ path: '/app' })).status).toBe(400)
    for (let i = 0; i < 18; i++) await send({ message: 'again', path: '/app' })
    expect((await send({ message: 'again', path: '/app' })).status).toBe(429)
  })

  it('become an error row placed at the page', () => {
    const e = parse(JSON.stringify({ level: 50, msg: 'browser error', path: '/app/send', err: { message: 'TypeError: x', stack: 'at f (a.js:1:2)' } }))
    expect(e).toMatchObject({ level: 'error', kind: 'error', path: '/app/send', message: 'browser error: TypeError: x' })
  })
})
