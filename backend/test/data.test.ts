/** Contacts, names, prices, activity indexing and infrastructure behaviour. Provider responses are simulated where noted. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Keypair, PublicKey } from '@solana/web3.js'
import { randomUUID } from 'node:crypto'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { indexTick } from '../src/service/activity/activity'
import { nameAccount } from '../src/service/names/names'
import { waitFor, Api, closeCtx, fundSol, newAccount, signIn, signedRelay, testCtx, VirtualPasskey } from './helpers'

/** Simulated providers (clearly fake): SNS RPC and Jupiter. */
const owners = new Map<string, string>()
let jupiter: 'ok' | 'down' = 'ok'
let calls = { name: 0, price: 0 }
const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input)
  if (url.includes('lite-api.jup.ag')) {
    calls.price++
    if (jupiter === 'down') throw Object.assign(new Error('down'), { name: 'TypeError' })
    return new Response(JSON.stringify({ So11111111111111111111111111111111111111112: { usdPrice: 150.25 } }), { status: 200 })
  }
  calls.name++
  const body = JSON.parse(String(init?.body))
  const owner = owners.get(body.params[0])
  // Name registry header: parent (32) | owner (32) | class (32)
  const data = owner ? Buffer.concat([Buffer.alloc(32), new PublicKey(owner).toBuffer(), Buffer.alloc(32)]) : null
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: data ? { data: [data.toString('base64'), 'base64'] } : null } }), { status: 200 })
}
const setName = (label: string, owner: string | null) => (owner ? owners.set(nameAccount(label), owner) : owners.delete(nameAccount(label)))

let ctx: Ctx
let app: ReturnType<typeof createApp>
beforeAll(async () => {
  ctx = await testCtx({}, { fetch: fakeFetch })
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

describe('contacts', () => {
  let a: Api
  let b: Api
  let pk: VirtualPasskey
  beforeAll(async () => {
    a = new Api(app)
    pk = (await newAccount(a)).pk
    b = new Api(app)
    await newAccount(b)
  })

  it('creates, reads, updates and deletes, with tombstones in incremental sync', async () => {
    const id = randomUUID()
    const addr = Keypair.generate().publicKey.toBase58()
    const start = (await a.get('/v1/contacts?since=0')).body.cursor
    const c1 = await a.put(`/v1/contacts/${id}`, { name: 'Ada', address: addr, note: 'rent' })
    expect(c1.status).toBe(201)
    expect(c1.body.contact).toMatchObject({ name: 'Ada', address: addr, version: 1, paidBefore: false, deleted: false })
    const up = await a.put(`/v1/contacts/${id}`, { name: 'Ada O.', address: addr, version: 1 })
    expect(up.status).toBe(200)
    expect(up.body.contact.version).toBe(2)
    const sync1 = await a.get(`/v1/contacts?since=${start}`)
    expect(sync1.body.contacts.map((x: any) => x.name)).toEqual(['Ada O.'])
    const del = await a.del(`/v1/contacts/${id}?version=2`)
    expect(del.status).toBe(200)
    const sync2 = await a.get(`/v1/contacts?since=${sync1.body.cursor}`)
    expect(sync2.body.contacts).toHaveLength(1)
    expect(sync2.body.contacts[0]).toMatchObject({ id, deleted: true })
    expect((await a.get('/v1/contacts')).body.contacts.find((x: any) => x.id === id)).toBeUndefined()
  })

  it('a second signed-in client (new device) sees the same synced contacts', async () => {
    const id = randomUUID()
    await a.put(`/v1/contacts/${id}`, { name: 'Bola', address: Keypair.generate().publicKey.toBase58() })
    const other = new Api(app, (await signIn(new Api(app), pk, 'lookup')).body.session.accessToken)
    expect((await other.get('/v1/contacts')).body.contacts.map((x: any) => x.id)).toContain(id)
  })

  it('detects concurrent edits instead of overwriting them', async () => {
    const id = randomUUID()
    const addr = Keypair.generate().publicKey.toBase58()
    await a.put(`/v1/contacts/${id}`, { name: 'Chi', address: addr })
    const d1 = await a.put(`/v1/contacts/${id}`, { name: 'Chi (phone)', address: addr, version: 1 })
    const d2 = await a.put(`/v1/contacts/${id}`, { name: 'Chi (laptop)', address: addr, version: 1 })
    expect(d1.status).toBe(200)
    expect([d2.status, d2.body.code, d2.body.current.name]).toEqual([409, 'edit_conflict', 'Chi (phone)'])
    expect((await a.del(`/v1/contacts/${id}?version=1`)).status).toBe(409)
  })

  it('keeps contacts private to their account', async () => {
    const id = randomUUID()
    await a.put(`/v1/contacts/${id}`, { name: 'Secret', address: Keypair.generate().publicKey.toBase58() })
    expect((await b.get('/v1/contacts')).body.contacts.find((x: any) => x.id === id)).toBeUndefined()
    // Same id from another account creates that account's own row; it never touches A's.
    const theirs = await b.put(`/v1/contacts/${id}`, { name: 'Mine', address: Keypair.generate().publicKey.toBase58() })
    expect(theirs.status).toBe(201)
    expect((await b.del(`/v1/contacts/${id}`)).status).toBe(200)
    expect((await a.get('/v1/contacts')).body.contacts.find((x: any) => x.id === id).name).toBe('Secret')
    expect((await new Api(app).get('/v1/contacts')).status).toBe(401)
  })

  it('saves contacts on other chains, checking each address against its chain', async () => {
    const put = (body: Record<string, unknown>) => a.put(`/v1/contacts/${randomUUID()}`, body)
    const evm = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
    const g = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
    expect((await put({ name: 'Ada (Base)', chain: 'base', address: evm })).body.contact).toMatchObject({ chain: 'base', address: evm })
    expect((await put({ name: 'Ada (Stellar)', chain: 'stellar', address: g })).body.contact.chain).toBe('stellar')
    expect((await put({ name: 'Ada (Sui)', chain: 'sui', address: '0x' + 'ab'.repeat(32) })).status).toBe(201)
    // An address valid on one chain is refused on another.
    expect((await put({ name: 'Wrong', chain: 'stellar', address: evm })).body.error).toMatch(/not a valid Stellar address/)
    expect((await put({ name: 'Wrong', chain: 'solana', address: g })).status).toBe(400)
    expect((await put({ name: 'Wrong', chain: 'ethereum', address: '0x' + 'ab'.repeat(32) })).status).toBe(400)
    // Without a chain, a contact is on Solana as before.
    expect((await put({ name: 'Old client', address: Keypair.generate().publicKey.toBase58() })).body.contact.chain).toBe('solana')
  })

  it('validates addresses, exports, and bulk-deletes', async () => {
    expect((await a.put(`/v1/contacts/${randomUUID()}`, { name: 'Bad', address: 'not-an-address' })).status).toBe(400)
    expect((await a.put('/v1/contacts/not-a-uuid', { name: 'X', address: Keypair.generate().publicKey.toBase58() })).status).toBe(400)
    const exp = await a.get('/v1/contacts/export')
    expect(exp.status).toBe(200)
    expect(exp.headers.get('content-disposition')).toContain('attachment')
    expect(exp.body.contacts.length).toBeGreaterThan(0)
    expect((await a.del('/v1/contacts')).status).toBe(400)
    const all = await a.req('DELETE', '/v1/contacts?confirm=all')
    expect(all.body.deleted).toBe(exp.body.contacts.length)
    expect((await a.get('/v1/contacts')).body.contacts).toHaveLength(0)
  })

  it('saves a .sol contact at its resolved owner and flags (never follows) a later owner change', async () => {
    const first = Keypair.generate().publicKey.toBase58()
    const second = Keypair.generate().publicKey.toBase58()
    setName('klyrotest', first)
    const id = randomUUID()
    const r = await a.put(`/v1/contacts/${id}`, { name: 'Shop', solName: 'klyrotest.sol' })
    expect(r.body.contact).toMatchObject({ address: first, solName: 'klyrotest.sol', nameOwnerChanged: null })
    setName('klyrotest', second)
    await ctx.redis.del('name:klyrotest') // the 1 h cache expired
    const list = await a.get('/v1/contacts?checkNames=1')
    const c = list.body.contacts.find((x: any) => x.id === id)
    expect(c.address).toBe(first) // payment destination unchanged
    expect(c.nameOwnerChanged).toEqual({ savedOwner: first, currentOwner: second })
    const mismatch = await a.put(`/v1/contacts/${id}`, { name: 'Shop', solName: 'klyrotest.sol', address: first, version: c.version })
    expect([mismatch.status, mismatch.body.code]).toEqual([400, 'invalid_address'])
  })

  it('marks recipients the account has paid before (from confirmed activity)', async () => {
    const api = new Api(app)
    const { pk: p, vault } = await newAccount(api)
    await fundSol(vault, 50_000_000)
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)
    const id = randomUUID()
    await api.put(`/v1/contacts/${id}`, { name: 'Paid', address: to })
    const r = await api.post('/v1/relay', await signedRelay(api, p, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }))
    expect((await waitFor(ctx, api, r.body.id)).status).toBe('confirmed')
    expect((await api.get('/v1/contacts')).body.contacts.find((x: any) => x.id === id).paidBefore).toBe(true)
  })
})

describe('names and prices (simulated providers)', () => {
  it('resolves, caches for an hour, rejects invalid names and reports unregistered ones', async () => {
    const api = new Api(app)
    await newAccount(api)
    const owner = Keypair.generate().publicKey.toBase58()
    setName('cachedname', owner)
    await ctx.redis.del('name:cachedname')
    calls.name = 0
    const r1 = await api.get('/v1/names/cachedname.sol')
    const r2 = await api.get('/v1/names/CachedName')
    expect([r1.body.owner, r1.body.cached, r2.body.cached]).toEqual([owner, false, true])
    expect(calls.name).toBe(1)
    expect(await ctx.redis.ttl('name:cachedname')).toBeGreaterThan(3500)
    expect((await api.get('/v1/names/bad%20name')).status).toBe(400)
    const none = await api.get('/v1/names/definitely-unregistered-xyz')
    expect([none.body.registered, none.body.owner]).toEqual([false, null])
    expect((await new Api(app).get('/v1/names/cachedname')).status).toBe(401)
  })

  it('serves the SOL price with a 60 s cache, a stale flag on outage, and never a fabricated price', async () => {
    await ctx.redis.del('price:sol', 'price:sol:last')
    jupiter = 'down'
    const none = await new Api(app).get('/v1/price/sol')
    expect([none.status, none.body.code]).toEqual([502, 'provider_unreachable'])
    jupiter = 'ok'
    calls.price = 0
    const p1 = await new Api(app).get('/v1/price/sol')
    const p2 = await new Api(app).get('/v1/price/sol')
    expect([p1.body.price, p1.body.fresh, p1.body.stale, calls.price]).toEqual([150.25, true, false, 1])
    expect(p2.body.price).toBe(150.25)
    expect(await ctx.redis.ttl('price:sol')).toBeLessThanOrEqual(60)
    await ctx.redis.del('price:sol')
    jupiter = 'down'
    const stale = await new Api(app).get('/v1/price/sol')
    expect([stale.status, stale.body.price, stale.body.stale, stale.body.fresh]).toEqual([200, 150.25, true, false])
    jupiter = 'ok'
  })
})

describe('activity indexer', () => {
  it('indexes incoming and outgoing events once, even when the relayer saw them too, and pages', async () => {
    const api = new Api(app)
    const { pk, vault, address } = await newAccount(api)
    await fundSol(vault, 80_000_000) // incoming SOL, seen only by the indexer
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)
    for (let n = 0; n < 2; n++) {
      const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }))
      expect((await waitFor(ctx, api, r.body.id)).status).toBe('confirmed')
    }
    const { rows } = await ctx.db.query('select id from accounts where address = $1', [address])
    await indexTick(ctx, Number(rows[0].id))
    await indexTick(ctx, Number(rows[0].id)) // idempotent
    const feed = await api.get('/v1/activity?limit=50')
    const kinds = feed.body.items.map((x: any) => x.kind).sort()
    expect(kinds).toEqual(['account_created', 'sol_received', 'transfer_sol', 'transfer_sol'])
    const dup = await ctx.db.query('select signature, count(*)::int as n from activity where account_id = $1 group by signature, ix_index having count(*) > 1', [rows[0].id])
    expect(dup.rows).toEqual([])
    const p1 = await api.get('/v1/activity?limit=2')
    const p2 = await api.get(`/v1/activity?limit=2&cursor=${p1.body.nextCursor}`)
    expect(p1.body.items).toHaveLength(2)
    expect(p2.body.items).toHaveLength(2)
    expect(new Set([...p1.body.items, ...p2.body.items].map((x: any) => x.id)).size).toBe(4)
  })

  it('resumes from its checkpoint after a restart without re-adding or missing events', async () => {
    const api = new Api(app)
    const { vault, address } = await newAccount(api)
    const { rows } = await ctx.db.query('select id from accounts where address = $1', [address])
    const id = Number(rows[0].id)
    await fundSol(vault, 10_000_000)
    await indexTick(ctx, id)
    const before = (await ctx.db.query('select count(*)::int as n from activity where account_id = $1', [id])).rows[0].n
    await fundSol(vault, 20_000_000)
    const restarted = await testCtx({}, { fetch: fakeFetch }) // fresh process state, same DB
    await indexTick(restarted, id)
    await closeCtx(restarted)
    const after = await ctx.db.query(`select kind, detail->>'lamports' as l from activity where account_id = $1 and kind = 'sol_received' order by id`, [id])
    expect(after.rows.map((r) => r.l)).toEqual(['10000000', '20000000'])
    expect(before).toBe(2) // account_created + first receipt
  })

  it('isolates the feed per account', async () => {
    const x = new Api(app)
    await newAccount(x)
    const feed = await x.get('/v1/activity')
    expect(feed.body.items.every((i: any) => i.kind === 'account_created' || i.detail)).toBe(true)
    expect(feed.body.items.length).toBeLessThanOrEqual(1)
  })
})

describe('infrastructure', () => {
  it('sets Cache-Control: no-store and the error shape everywhere, and refuses foreign origins', async () => {
    const r = await new Api(app).get('/v1/nope')
    expect([r.status, r.body.code, r.headers.get('cache-control')]).toEqual([404, 'not_found', 'no-store'])
    const o = await new Api(app).get('/health', { origin: 'https://evil.example' })
    expect([o.status, o.body.code]).toEqual([403, 'origin_not_allowed'])
    const big = await new Api(app).post('/v1/auth/challenge', { purpose: 'session', pad: 'x'.repeat(70_000) })
    expect(big.status).toBe(413)
    const h = await new Api(app).get('/health')
    expect(h.body.features.relay).toBe(true)
    expect(h.headers.get('cache-control')).toBe('no-store')
  })

  it('fails closed when Redis is down: auth abuse controls are never silently disabled', async () => {
    const down = await testCtx({ REDIS_URL: 'redis://127.0.0.1:6399/0' }, { fetch: fakeFetch })
    const dApp = createApp(down)
    const r = await new Api(dApp).post('/v1/auth/challenge', { purpose: 'session' })
    expect([r.status, r.body.code]).toEqual([503, 'unavailable'])
    const ready = await new Api(dApp).get('/v1/health/ready')
    expect([ready.status, ready.body.redis, ready.body.db]).toEqual([503, false, true])
    await closeCtx(down)
  })

  it('rejects an unknown X-Network value and a network the server does not serve', async () => {
    expect((await new Api(app, undefined, 'testnet').post('/v1/auth/challenge', { purpose: 'session' })).status).toBe(400)
    const m = await new Api(app, undefined, 'mainnet').post('/v1/auth/challenge', { purpose: 'session' })
    expect([m.status, m.body.code]).toEqual([400, 'not_configured'])
  })

  it('keeps the legacy routes the frontend already calls', async () => {
    const naira = await new Api(app).get('/ngn/onramp/rate')
    expect([naira.status, naira.body.code]).toEqual([503, 'not_configured'])
    // Part 2: the assistant now requires a signed-in session on both paths.
    const chat = await new Api(app).post('/assistant/chat', { messages: [{ role: 'user', content: 'hi' }] })
    expect([chat.status, chat.body.code]).toEqual([401, 'unauthorized'])
  })
})
