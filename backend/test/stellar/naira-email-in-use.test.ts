/** Registering a naira customer whose email Linq already has: a clear answer, and nobody else's reference in it. */
import { describe, expect, it } from 'vitest'
import type { Ctx } from '../../src/configuration/context'
import { verifyCustomer } from '../../src/service/stellar/onramp'

const person = { firstName: 'A', lastName: 'B', email: 'a@example.com', phone: '08012345678' }
const answering = (message: string) => {
  const paths: string[] = []
  const fetch = async (url: string) => (paths.push(new URL(url).pathname), Response.json({ message }, { status: 422 }))
  return { paths, ctx: { cfg: { LINQ_API_URL: 'http://linq.test', LINQ_API_KEY: 'k' }, log: { error() {} }, fetch } as unknown as Ctx }
}
const TAKEN = 'This email is already registered under customerRef "kla_0123456789abcdef01234567"'

describe('an email Linq already has', () => {
  it('is email_in_use, does not repeat the holder, and sends no NIN', async () => {
    const { ctx, paths } = answering(TAKEN)
    const e = await verifyCustomer(ctx, 'kla_new', person, '11111111111', async () => null).catch((x) => x)
    expect([e.status, e.code]).toEqual([409, 'email_in_use'])
    expect(e.message).not.toContain('kla_')
    expect(paths).toEqual(['/b2b/customers'])
  })

  it("says which customer it is when it is the app's own", async () => {
    const { ctx } = answering(TAKEN)
    const e = await verifyCustomer(ctx, 'kla_new', person, '11111111111', async (ref) => (ref === 'kla_0123456789abcdef01234567' ? 'yours: user_7' : null)).catch((x) => x)
    expect([e.code, e.message]).toEqual(['email_in_use', 'yours: user_7'])
  })

  it('leaves other refusals as they were', async () => {
    const { ctx } = answering('phone is not valid')
    const e = await verifyCustomer(ctx, 'kla_new', person, '11111111111').catch((x) => x)
    expect([e.status, e.code]).toEqual([422, 'cashout_refused'])
  })
})
