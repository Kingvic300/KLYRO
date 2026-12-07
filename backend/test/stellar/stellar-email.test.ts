/** Email for Stellar wallets: verify with a code, then security alerts go to it. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createApp } from '../../src/app'
import { MemoryProvider } from '../../src/gateway/email'
import { event, seenDevice } from '../../src/service/stellar/events'
import { ORIGIN, closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const A = 'G' + 'E'.repeat(55)
const STELLAR = { STELLAR_NETWORK: 'testnet', STELLAR_FACTORY_ID: 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE', STELLAR_PAYMASTER_SECRET: 'SBUCMGOAUZ2VHPDHLFHUJKKN57G6YDOMFL3Y3T7CZZRLUOFKWA2IL2NO', STELLAR_RPC_URL: 'http://127.0.0.1:9' }

describe('Stellar wallet email', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const mail = new MemoryProvider()
  beforeAll(async () => {
    ctx = await testCtx(STELLAR, { email: mail })
    app = createApp(ctx)
    await ctx.db.query('delete from email_codes where stellar_address = $1', [A])
    await ctx.db.query('delete from stellar_emails where address = $1', [A])
    await ctx.redis.set('st:tok:' + createHash('sha256').update('mailtoken').digest('hex'), A, 'EX', 600)
  })
  afterAll(async () => {
    await app.close()
    await closeCtx(ctx)
  })
  const call = (method: string, path: string, body?: unknown, token = 'mailtoken') =>
    app.request(`/v1/stellar/accounts/${A}/email${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })
  const lastCode = () => /(\d{6})/.exec(mail.sent.at(-1)!.text)![1]

  it('needs the wallet signed in, with no Solana network involved', async () => {
    expect((await call('GET', '', undefined, 'nope')).status).toBe(401)
    expect((await call('GET', '')).status).toBe(200)
  })

  it('sends a code, refuses a wrong one, and verifies with the right one', async () => {
    const s = await call('POST', '/start', { email: 'Me@Example.com' })
    expect(s.status).toBe(200)
    expect(mail.sent.at(-1)!.to).toBe('me@example.com')
    expect(await (await call('GET', '')).json()).toMatchObject({ email: 'me@example.com', verified: false })
    const code = lastCode()
    const wrong = code === '000000' ? '111111' : '000000'
    expect((await call('POST', '/verify', { code: wrong })).status).toBe(400)
    const v = await call('POST', '/verify', { code })
    expect(v.status).toBe(200)
    expect(await (await call('GET', '')).json()).toMatchObject({ email: 'me@example.com', verified: true })
  })

  it('emails a security alert for a new-device sign-in, not for a routine one', async () => {
    const before = mail.sent.length
    await event(ctx, { address: A, kind: 'sign_in', title: 'Signed in' })
    await event(ctx, { address: A, kind: 'sign_in', title: 'Signed in on a new device' })
    await new Promise((r) => setTimeout(r, 50))
    expect(mail.sent.length).toBe(before + 1)
    expect(mail.sent.at(-1)!.subject).toBe('Klyro security alert: Signed in on a new device')
  })

  it('knows a browser that used the wallet before, so its sign-in is not a new device', async () => {
    await ctx.redis.del(`st:devices:${A}`, `st:devices:G${'F'.repeat(55)}`)
    expect(await seenDevice(ctx, A, 'browser-one-0001')).toBe(false)
    expect(await seenDevice(ctx, A, 'browser-one-0001')).toBe(true)
    expect(await seenDevice(ctx, A, 'browser-two-0002')).toBe(false)
    // An app too old to send an id: treated as unseen, as before.
    expect(await seenDevice(ctx, A, undefined)).toBe(false)
    expect(await seenDevice(ctx, 'G' + 'F'.repeat(55), 'browser-one-0001')).toBe(false)
  })

  it('removes the email', async () => {
    expect((await call('DELETE', '')).status).toBe(200)
    expect(await (await call('GET', '')).json()).toMatchObject({ email: null, verified: false })
  })
})
