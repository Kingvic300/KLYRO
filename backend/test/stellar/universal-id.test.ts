/** Klyro ID over HTTP against Postgres and Redis: claiming, changing, holds, look-alikes, resolving, premium orders, suspension. */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Api, VirtualPasskey, closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { smartWalletAddress } from '../../src/gateway/evm'
import { PREMIUM_WORDS, look, normalizeUsername, parseName, tierOf } from '../../src/service/ids/names'
import { fulfilUsername } from '../../src/service/stellar/usernames'
import { migrate } from '../../src/data/migrate'

const tag = Date.now().toString(36).slice(-6).replace(/[01]/g, 'x')
let ctx: Ctx
let app: ReturnType<typeof createApp>

/** A wallet with a sign-in; `confirmed`: made with the passkey just now. */
async function person(confirmed = true) {
  const pk = new VirtualPasskey()
  const address = StrKey.encodeContract(Keypair.random().rawPublicKey())
  const token = randomUUID()
  const h = createHash('sha256').update(token).digest('hex')
  await ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', $2, $3)`, [address, Buffer.from(pk.publicKey), randomUUID()])
  await ctx.redis.set(`st:tok:${h}`, address, 'EX', 600)
  const confirm = () => ctx.redis.set(`st:fresh:${h}`, '1', 'EX', 300)
  if (confirmed) await confirm()
  const api = new Api(app, token)
  const base = `/v1/stellar/accounts/${address}/id`
  return { address, api, base, confirm, pk, claim: (name: string, extra = {}) => api.post(base, { name, ...extra }) }
}
const card = async (name: string) => (await person()).api.get(`/v1/ids/${name}`)

beforeAll(async () => {
  ctx = await testCtx({
    STELLAR_NETWORK: 'testnet',
    STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ',
    STELLAR_PAYMASTER_SECRET: Keypair.random().secret(),
    EVM_WALLETS_ENABLED: 'true',
    EVM_RELAYER_KEY: `0x${'11'.repeat(32)}`,
    EVM_PAYMASTER_OWNER: `0x${'22'.repeat(20)}`,
    LOG_LEVEL: 'error',
  })
  await migrate(ctx.db)
  app = createApp(ctx)
})
afterAll(async () => {
  if (ctx) await closeCtx(ctx)
})

describe('names', () => {
  it('reads every way of typing one', () => {
    for (const x of ['@Victor', 'victor@klyro', ' VICTOR@KLYRO ', 'victor']) expect(parseName(x)).toEqual({ ok: true, name: 'victor' })
    expect(parseName('victor@gmail').ok).toBe(false)
  })
  it('refuses posing as Klyro, also with digits or underscores, and offensive names', () => {
    for (const x of ['klyro', 'k1yro', 'the_klyro', 'pay', 'p4y', 'p_a_y', 'supp0rt', 'sup_port', 'adm1n', 'b1nance', 'fuckyou', 'sh1t']) expect(normalizeUsername(x).ok, x).toBe(false)
    for (const x of ['victor', 'kingvic', 'cryptoqueen', 'vic', 'grape_ade', 'scunthorpe']) expect(normalizeUsername(x).ok, x).toBe(true)
  })
  it('sells short names and listed words, and gives the rest away', () => {
    for (const x of ['vic', 'king', 'vault', 'shop']) expect(tierOf(x)).toBe('premium')
    for (const x of ['victor', 'kingvic']) expect(tierOf(x)).toBe('standard')
  })
  it('keeps the migration and the code on the same word list and look-alike rule', async () => {
    const sql = readFileSync(new URL('../../migrations/083_universal_id.sql', import.meta.url), 'utf8')
    const listed = /name in \(([^)]*)\)/.exec(sql)![1]!.match(/[a-z]+/g)
    expect(listed).toEqual(PREMIUM_WORDS)
    for (const x of ['v1c_t0r', 'a_b_c1', 'plain']) expect((await ctx.db.query(`select translate($1::text, '01_', 'ol') as l`, [x])).rows[0].l).toBe(look(x))
  })
})

describe('claiming', () => {
  it('is free, lasts, and is unique whatever the case', async () => {
    const a = await person(false)
    const name = `ada${tag}`
    expect((await a.api.get(`/v1/stellar/accounts/${a.address}/username/quote?name=${name}`)).body).toMatchObject({ available: true, tier: 'standard', priceUsdc: '0' })
    const r = await a.claim(name.toUpperCase())
    expect(r.status).toBe(200)
    expect(r.body.id).toMatchObject({ id: `${name}@klyro`, tier: 'standard', expiresAt: null })
    expect((await a.api.get(`/v1/stellar/usernames?address=${a.address}`)).body).toMatchObject({ name, expiresAt: null, priceUsdc: '0' })
    expect((await a.api.get(`/v1/stellar/usernames/${name}@klyro`)).body).toEqual({ name, address: a.address })
    const b = await person()
    expect((await b.claim(name)).body.code).toBe('username_taken')
  })
  it('two people claiming one name at once: exactly one gets it', async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => person()))
    const got = await Promise.all(all.map((p) => p.claim(`race${tag}`)))
    expect(got.filter((r) => r.status === 200)).toHaveLength(1)
    expect(got.filter((r) => r.body.code === 'username_taken')).toHaveLength(5)
  })
  it('refuses a look-alike of someone else’s name', async () => {
    await (await person()).claim(`bol${tag}o`)
    const b = await person()
    for (const x of [`b0l${tag}o`, `bo1${tag}o`, `bol_${tag}o`]) expect((await b.claim(x)).body.code, x).toBe('username_taken')
  })
  it('needs a sign-in for that wallet', async () => {
    const [a, b] = [await person(), await person()]
    expect((await b.api.post(a.base, { name: `x${tag}abc` })).status).toBe(403)
    expect((await new Api(app).post(a.base, { name: `x${tag}abc` })).status).toBe(401)
  })
})

describe('changing and giving up', () => {
  it('asks first, needs a fresh confirmation, forwards the old name and holds it', async () => {
    const a = await person(false)
    const [one, two] = [`first${tag}`, `second${tag}`]
    await a.claim(one)
    const idOf = async () => (await ctx.db.query('select id from stellar_usernames where address = $1', [a.address])).rows[0].id
    const inner = await idOf()
    expect((await a.claim(two)).body.code).toBe('has_id')
    expect((await a.claim(two, { replace: true })).body.code).toBe('confirm_identity')
    await a.confirm()
    const r = await a.claim(two, { replace: true })
    expect(r.body).toMatchObject({ id: { name: two }, forwarding: [{ id: `${one}@klyro` }], changesLeft: 0 })
    expect(await idOf()).toBe(inner)
    expect((await a.api.get(`/v1/stellar/usernames/${one}`)).body).toEqual({ name: two, address: a.address, was: one })
    expect((await (await person()).claim(one)).body.code).toBe('username_taken')
    expect((await a.claim(`third${tag}`, { replace: true })).body.code).toBe('too_many_changes')
    // Given up: neither name pays, and a stranger still cannot take either.
    expect((await a.api.del(a.base)).status).toBe(200)
    for (const n of [one, two]) {
      expect((await card(n)).status).toBe(404)
      expect((await (await person()).claim(n)).body.code).toBe('username_taken')
    }
    const actions = (await a.api.get(`${a.base}/history`)).body.items.map((x: { action: string }) => x.action)
    expect(actions).toEqual(['released', 'changed', 'claimed'])
  })
  it('the history cannot be edited', async () => {
    await expect(ctx.db.query(`delete from username_events`)).rejects.toThrow(/append-only/)
  })
})

describe('resolving', () => {
  it('gives the right address for a network the owner switched on, and nothing else', async () => {
    const a = await person()
    const b = await person()
    const name = `reso${tag}`
    await a.claim(name, { networks: ['sepolia'] })
    const ask = (q: string) => b.api.get(`${b.base}/resolve?name=${name}@klyro&${q}`)
    expect((await ask('network=stellar&asset=USDC')).body.address).toBe(a.address)
    const evm = await ask('network=sepolia&asset=ETH')
    expect(evm.body.address.toLowerCase()).toBe(smartWalletAddress(new Uint8Array(a.pk.publicKey)).toLowerCase())
    expect((await ask('network=base-sepolia')).body.code).toBe('network_not_accepted')
    expect((await ask('network=solana')).body.code).toBe('unknown_network')
    expect((await ask('network=sepolia&asset=XLM')).body.code).toBe('asset_not_supported')
    expect((await new Api(app).get(`${b.base}/resolve?name=${name}&network=stellar`)).status).toBe(401)
    // The public card names the networks but never the other addresses.
    const c = await card(name)
    expect(c.body.networks.map((n: { id: string }) => n.id)).toEqual(['stellar', 'sepolia'])
    expect(JSON.stringify(c.body).toLowerCase()).not.toContain(evm.body.address.toLowerCase())
  })
  it('switching a network on needs a confirmation; off does not', async () => {
    const a = await person(false)
    await a.claim(`nets${tag}`)
    expect((await a.api.put(`${a.base}/networks`, { networks: ['sepolia'] })).body.code).toBe('confirm_identity')
    await a.confirm()
    expect((await a.api.put(`${a.base}/networks`, { networks: ['sepolia'] })).status).toBe(200)
    await ctx.redis.del(...(await ctx.redis.keys('st:fresh:*')))
    const off = await a.api.put(`${a.base}/networks`, { networks: [] })
    expect(off.body.networks.filter((n: { on: boolean }) => n.on).map((n: { id: string }) => n.id)).toEqual(['stellar'])
  })
})

describe('premium', () => {
  const four = `z${tag.slice(-3)}`
  const order = async (p: Awaited<ReturnType<typeof person>>, name: string, months = 12) => p.api.post(`/v1/stellar/accounts/${p.address}/username/order`, { name, months })

  it('is priced by the server, never claimed free, and granted only once paid', async () => {
    const a = await person()
    expect((await a.claim(four)).body.code).toBe('premium_name')
    expect((await order(a, `free${tag}`)).body.code).toBe('free_name')
    const o = await order(a, four, 24)
    expect(o.body).toMatchObject({ kind: 'buy', tier: 'premium', yearlyUsdc: '10', priceUsdc: '20', action: { amount: '20', asset: 'USDC' } })
    expect((await card(four)).status).toBe(404)
    // Held for the buyer while they pay.
    expect((await order(await person(), four)).body.code).toBe('username_taken')
    expect(await fulfilUsername(ctx, o.body.requestId, a.address)).toMatchObject({ status: 'granted', months: 24 })
    expect((await card(four)).body.tier).toBe('premium')
    // Renews at the price it was bought at.
    await ctx.db.query(`update stellar_usernames set renewal_usdc = '7' where name = $1`, [four])
    expect((await order(a, four)).body).toMatchObject({ kind: 'renew', priceUsdc: '7' })
  })
  it('an unpaid order can be cancelled by its owner, and then never paid', async () => {
    const [a, b] = [await person(), await person()]
    const name = `y${tag.slice(-3)}`
    const o = await order(a, name)
    expect((await b.api.post(`${b.base}/orders/${o.body.orderId}/cancel`)).body.code).toBe('not_cancellable')
    expect((await a.api.get(a.base)).body.openOrder).toMatchObject({ id: o.body.orderId })
    expect((await a.api.post(`${a.base}/orders/${o.body.orderId}/cancel`)).status).toBe(200)
    expect((await ctx.db.query('select status from payment_requests where id = $1', [o.body.requestId])).rows[0].status).toBe('cancelled')
    expect(await fulfilUsername(ctx, o.body.requestId, a.address)).toBeNull()
    expect((await order(b, name)).status).toBe(201)
  })
  it('lists names still for sale with their prices', async () => {
    await ctx.db.query(`update username_orders set status = 'cancelled' where name = 'vault' and status = 'awaiting_payment'`)
    const r = (await (await person()).api.get(`/v1/stellar/accounts/${(await person()).address}/id/premium`)).status
    expect(r).toBe(403)
    const a = await person()
    const list = (await a.api.get(`${a.base}/premium?q=vau`)).body
    expect(list.items).toContainEqual({ name: 'vault', id: 'vault@klyro', yearlyUsdc: '15' })
  })
})

it('a suspended ID stops paying, cannot be swapped away, and only staff can suspend', async () => {
  const a = await person()
  const name = `susp${tag}`
  await a.claim(name)
  expect((await a.api.post(`/v1/admin/ids/${name}/status`, { status: 'suspended', reason: 'test' })).status).toBe(401)
  await ctx.db.query(`update stellar_usernames set status = 'suspended' where name = $1`, [name])
  expect((await card(name)).status).toBe(404)
  expect((await a.claim(`other${tag}`, { replace: true })).body.code).toBe('id_suspended')
  expect((await a.api.del(a.base)).body.code).toBe('id_suspended')
  expect((await (await person()).claim(name)).body.code).toBe('username_taken')
})
