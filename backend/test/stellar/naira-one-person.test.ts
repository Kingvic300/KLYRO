/** One person is one Linq customer in every Klyro wallet and Connect app: matched by NIN and name, never by email alone. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { createApp } from '../../src/app'
import { migrate } from '../../src/data/migrate'
import { hashKey } from '../../src/service/connect/connect'
import { OnrampService } from '../../src/service/onramp.service'

const APPS = [{ id: 'app_person1', key: `klyro_test_${'p'.repeat(32)}` }, { id: 'app_person2', key: `klyro_test_${'q'.repeat(32)}` }]
const WALLETS = ['CPERSONWALLET1', 'CPERSONWALLET2']
const ADA = { firstName: 'Ada', lastName: 'Obi', email: 'ada-person@example.com', phone: '08012345678', nin: '71000000001' }
const BAD_NIN = '00000000000'
/** Linq as it behaves: one customer per email, one per NIN, and a refusal that names the holder. */
const linq = { byEmail: new Map<string, string>(), byNin: new Map<string, string>(), verified: new Set<string>(), nins: [] as string[] }
let ctx: Ctx
let app: Awaited<ReturnType<typeof createApp>>

const register = async (a: number, customerRef: string, over: Partial<typeof ADA> = {}) => {
  const r = await app.request('/v1/connect/naira/customers', { method: 'POST', headers: { 'x-klyro-key': APPS[a]!.key, 'content-type': 'application/json' }, body: JSON.stringify({ ...ADA, ...over, customerRef }) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const wallet = (address: string, over: Partial<typeof ADA> = {}) =>
  new OnrampService(ctx).postAccountsByAddressOnrampCustomer(address, ((schema: any) => schema.parse({ ...ADA, birthDate: '1990-01-01', bankCode: '058', accountNumber: '0123456789', ...over })) as never)
const refOf = async (a: number, customerRef: string) => (await ctx.db.query('select coalesce(shared_ref, linq_ref) as ref, verified_at from connect_naira_customers where app_id = $1 and customer_ref = $2', [APPS[a]!.id, customerRef])).rows[0]
const walletRef = async (address: string) => (await ctx.db.query('select customer_ref as ref, verified_at from linq_customers where address = $1', [address])).rows[0]
const clean = async () => {
  const ids = APPS.map((a) => a.id)
  await ctx.db.query(`delete from linq_identities where linq_ref in (select linq_ref from connect_naira_customers where app_id = any($1) union select customer_ref from linq_customers where address = any($2))`, [ids, WALLETS])
  await ctx.db.query('delete from connect_naira_customers where app_id = any($1)', [ids])
  for (const t of ['linq_customers', 'kyc', 'stellar_events']) await ctx.db.query(`delete from ${t} where address = any($1)`, [WALLETS])
  for (const k of [...ids.map((i) => `*cnk:${i}*`), '*onramp:kyc:CPERSON*']) for (const f of await ctx.redis.keys(k)) await ctx.redis.del(f)
}

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    const b = init?.body ? JSON.parse(String(init.body)) : null
    if (u.pathname === '/nigerian-banks.json') return Response.json({ data: [{ name: 'GTBank', bank_code: '058' }] })
    if (u.pathname === '/b2b/verifybank') return Response.json({ accountName: 'OBI ADA' })
    if (u.pathname === '/b2b/customers') {
      const holder = linq.byEmail.get(b.email)
      if (holder && holder !== b.customerRef) return Response.json({ message: `This email is already registered under customerRef "${holder}"` }, { status: 422 })
      linq.byEmail.set(b.email, b.customerRef)
      return Response.json({ customerRef: b.customerRef, verified: linq.verified.has(b.customerRef) })
    }
    if (u.pathname === '/b2b/customers/kyc') {
      linq.nins.push(b.nin)
      if (b.nin === BAD_NIN) return Response.json({ verified: false })
      if (linq.byNin.has(b.nin)) return Response.json({ message: 'This NIN has already been used for verification' }, { status: 400 })
      linq.byNin.set(b.nin, b.customerRef)
      linq.verified.add(b.customerRef)
      return Response.json({ verified: true })
    }
    throw new Error(`unexpected request to ${u.host}${u.pathname}`)
  }) as typeof fetch
  ctx = await testCtx(
    { STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), LINQ_ENABLED: '1', LINQ_API_KEY: 'k', LINQ_API_URL: 'http://linq.test', LINQ_BANKS_URL: 'http://linq.test/nigerian-banks.json' },
    { fetch: fake },
  )
  await migrate(ctx.db)
  app = await createApp(ctx)
  await clean()
  for (const a of APPS) {
    await ctx.db.query('delete from dev_apps where id = $1', [a.id])
    await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret) values ($1,$2,$3,$4,$5,$6,$7)', [a.id, Keypair.random().publicKey(), a.id, [], hashKey(a.key), 'klyro_test_x', 's'])
  }
})
beforeEach(async () => {
  await clean()
  for (const x of [linq.byEmail, linq.byNin, linq.verified]) x.clear()
  linq.nins.length = 0
})
afterAll(async () => {
  await clean()
  for (const a of APPS) {
    await ctx.db.query('delete from dev_usage where app_id = $1', [a.id])
    await ctx.db.query('delete from dev_apps where id = $1', [a.id])
  }
  await closeCtx(ctx)
})

describe('someone Klyro already verified', () => {
  it('in a wallet is verified in an app at once, as the same Linq customer', async () => {
    await wallet(WALLETS[0]!)
    expect(await register(0, 'user_1')).toMatchObject({ status: 200, json: { customerRef: 'user_1', verified: true } })
    expect(await refOf(0, 'user_1')).toMatchObject({ ref: (await walletRef(WALLETS[0]!)).ref, verified_at: expect.any(Date) })
    expect(linq.nins).toEqual([ADA.nin]) // sent once
  })

  it('in an app is verified in another app and in a wallet, also with another email', async () => {
    await register(0, 'user_1')
    const { ref } = await refOf(0, 'user_1')
    expect((await register(1, 'someone', { email: 'other-person@example.com' })).status).toBe(200)
    expect((await refOf(1, 'someone')).ref).toBe(ref)
    await wallet(WALLETS[0]!)
    expect(await walletRef(WALLETS[0]!)).toMatchObject({ ref, verified_at: expect.any(Date) })
    expect((await register(0, 'user_1')).status).toBe(200) // and again under the first
  })

  it('still verifies one wallet only', async () => {
    await register(0, 'user_1')
    await wallet(WALLETS[0]!)
    await expect(wallet(WALLETS[1]!)).rejects.toMatchObject({ code: 'kyc_in_use' })
    expect((await walletRef(WALLETS[1]!))?.verified_at ?? null).toBeNull()
  })
})

describe('what does not link two people', () => {
  it('the same email with another NIN', async () => {
    await wallet(WALLETS[0]!)
    const r = await register(0, 'user_1', { nin: '71000000002' })
    expect([r.status, r.json.code]).toEqual([409, 'email_in_use'])
    expect(r.json.error).not.toMatch(/kl[ya]_/)
    expect((await refOf(0, 'user_1')).verified_at).toBeNull()
  })

  it('the same NIN with another name', async () => {
    await wallet(WALLETS[0]!)
    const r = await register(0, 'user_1', { firstName: 'John', lastName: 'Bello' })
    expect([r.status, r.json.code]).toEqual([422, 'nin_not_verified'])
    expect((await refOf(0, 'user_1')).verified_at).toBeNull()
  })

  it('a verified customer sent again with another NIN', async () => {
    await register(0, 'user_1')
    expect((await register(0, 'user_1', { nin: '71000000002' })).json.code).toBe('nin_not_verified')
  })
})

describe('an email left behind by a failed try', () => {
  it('is finished under the first customer once the NIN is right', async () => {
    expect((await register(0, 'user_1', { nin: BAD_NIN })).json.code).toBe('nin_not_verified')
    const { ref } = await refOf(0, 'user_1')
    expect((await register(1, 'someone')).status).toBe(200)
    expect((await refOf(1, 'someone')).ref).toBe(ref)
    // The first try does not become verified by itself, nor with a wrong NIN.
    expect((await refOf(0, 'user_1')).verified_at).toBeNull()
    expect((await register(0, 'user_1', { nin: '71000000002' })).json.code).toBe('nin_not_verified')
  })

  it('is not taken over by another name', async () => {
    await register(0, 'user_1', { nin: BAD_NIN })
    expect((await register(1, 'someone', { firstName: 'John', lastName: 'Bello' })).json.code).toBe('email_in_use')
  })
})

it("names the app's own customer when the NIN is not known", async () => {
  await register(0, 'user_1')
  await ctx.db.query('delete from linq_identities where linq_ref = $1', [(await refOf(0, 'user_1')).ref])
  const r = await register(0, 'user_2', { nin: '71000000002' })
  expect(r.json).toMatchObject({ code: 'email_in_use', error: expect.stringContaining('customerRef "user_1"') })
})

it('never stores the NIN', async () => {
  await register(0, 'user_1')
  const all = [...(await ctx.db.query('select * from linq_identities')).rows, ...(await ctx.db.query('select * from connect_naira_customers')).rows]
  expect(JSON.stringify(all)).not.toContain(ADA.nin)
})
