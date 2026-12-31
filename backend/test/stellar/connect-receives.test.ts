/** Klyro Connect receive requests: a payment counts once, only when final, only if it is the right one, and the app is told once. */
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { toHex } from 'viem'
import { closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'
import { hashKey } from '../../src/service/connect/connect'
import { receivesTick } from '../../src/service/connect/receives'

const [APP, OTHER] = ['app_receivetest', 'app_receiveother']
const [KEY, KEY2] = [`klyro_test_${'r'.repeat(32)}`, `klyro_test_${'q'.repeat(32)}`]
const HOOK = 'https://example.com/receive-hook'
const PAYER = '0x52908400098527886E0F7030069857D2E4169EE7'
const SHOP = '0x8617E340B3D01FA5F11F306F4090FD50E238070D'
const G = Keypair.random().publicKey()

/** What the network shows for each hash. */
type Tx = { from?: string; to?: string; mon: string; ok?: boolean; final?: boolean; ago?: number }
let chain: Record<string, Tx> = {}
let down = false
let ctx: Ctx
let app: ReturnType<typeof createApp>
let n = 0

const hash = () => `0x${(Date.now() * 1000 + ++n).toString(16).padStart(64, 'a')}`
const call = async (method: string, path: string, body?: unknown, key = KEY) => {
  const r = await app.request(`/v1/connect${path}`, { method, headers: { 'x-klyro-key': key, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const ask = (over: Record<string, unknown> = {}) => ({ chain: 'monad', asset: 'MON', amount: '1.50', address: SHOP, idempotencyKey: `rcv-key-${Date.now()}-${++n}`, ...over })
const open = async (over: Record<string, unknown> = {}, key = KEY) => (await call('POST', '/receives', ask(over), key)).json.receive
const paid = async (id: string, txHash: string, key = KEY) => (await call('POST', `/receives/${id}/paid`, { txHash }, key)).json
const get = async (id: string) => (await call('GET', `/receives/${id}`)).json.receive
const names = async (id: string) => {
  const { rows } = await ctx.db.query('select payload from webhook_deliveries where url = $1 order by id', [HOOK])
  return rows.map((x) => (typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload)).filter((x) => x.data.id === id).map((x) => x.event)
}
const tick = async () => {
  await ctx.db.query(`update app_receives set checked_at = now() - interval '1 day' where app_id = any($1)`, [[APP, OTHER]])
  await receivesTick(ctx)
}
const clean = async () => {
  await ctx.db.query('delete from webhook_deliveries where url = $1', [HOOK])
  for (const t of ['app_receives', 'dev_usage']) await ctx.db.query(`delete from ${t} where app_id = any($1)`, [[APP, OTHER]])
  await ctx.db.query('delete from dev_apps where id = any($1)', [[APP, OTHER]])
}

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body ?? '{}'))
    if (down || !b.method) throw new Error(`unexpected request to ${url}`)
    const [p] = b.params as string[]
    const t = chain[p]
    const now = Math.floor(Date.now() / 1000)
    // Each transaction is in a block numbered by how old it is; the last ten seconds are not final.
    const result =
      b.method === 'eth_getTransactionReceipt' ? (t ? { status: t.ok === false ? '0x0' : '0x1', blockNumber: toHex(now - (t.ago ?? 0) + (t.final === false ? 1000 : 0)), logs: [] } : null)
      : b.method === 'eth_getTransactionByHash' ? (t ? { from: t.from ?? PAYER, to: t.to ?? SHOP, value: toHex(BigInt(Math.round(Number(t.mon) * 1e6)) * 10n ** 12n) } : null)
      : b.method === 'eth_getBlockByNumber' ? { number: p === 'finalized' ? toHex(now + 5) : p, timestamp: p === 'finalized' ? toHex(now) : p }
      : undefined
    return Response.json({ result })
  }) as typeof fetch
  ctx = await testCtx({ STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: StrKey.encodeContract(Keypair.random().rawPublicKey()), STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), STELLAR_RPC_URL: 'http://127.0.0.1:9' }, { fetch: fake })
  await migrate(ctx.db)
  app = createApp(ctx)
  await clean()
  for (const [id, k] of [[APP, KEY], [OTHER, KEY2]]) await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret, webhook_url) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, G, 'Receive test', [], hashKey(k), 'klyro_test_rrr', 'whsec', HOOK])
})
afterAll(async () => {
  await clean()
  await app.close()
  await closeCtx(ctx)
})
beforeEach(() => {
  ;[chain, down] = [{}, false]
})

describe('asking to be paid', () => {
  it('opens once for each key, and refuses what can not be paid', async () => {
    const body = ask({ metadata: { order: 7 }, customerRef: 'user_1' })
    const first = await call('POST', '/receives', body)
    expect([first.status, first.json.replayed]).toEqual([201, false])
    expect(first.json.receive).toMatchObject({ status: 'awaiting_payment', chain: 'monad', asset: 'MON', amount: '1.5', address: SHOP, payer: null, txHash: null, metadata: { order: 7 } })
    const again = await call('POST', '/receives', body)
    expect([again.status, again.json.replayed, again.json.receive.id]).toEqual([200, true, first.json.receive.id])
    const code = async (over: Record<string, unknown>) => (await call('POST', '/receives', ask(over))).json.code
    expect(await code({ asset: 'DOGE' })).toBe('unsupported_asset')
    expect(await code({ address: SHOP.slice(0, -1) })).toBe('bad_address')
    // A bare word is read as a Klyro ID, and nobody has this one.
    expect(await code({ address: 'nope' })).toBe('not_found')
    expect(await code({ payer: SHOP })).toBe('bad_address')
    expect((await call('POST', '/receives', ask({ amount: '0' }))).status).toBe(400)
    expect((await call('GET', `/receives/${first.json.receive.id}`, undefined, KEY2)).status).toBe(404)
    expect((await call('GET', '/receives?customerRef=user_1')).json.items).toHaveLength(1)
  })
})

describe('a payment', () => {
  it('counts when it is final, and the app hears once', async () => {
    const [r, h] = [await open({ payer: PAYER.toLowerCase() }), hash()]
    expect((await paid(r.id, h)).receive).toMatchObject({ status: 'confirming', txHash: h, payer: PAYER })
    chain[h] = { mon: '1.5', final: false }
    await tick()
    expect((await get(r.id)).status).toBe('confirming')
    chain[h].final = true
    await tick()
    await tick()
    expect(await get(r.id)).toMatchObject({ status: 'paid', paidAmount: '1.5', txHash: h, error: null })
    expect((await get(r.id)).paidAt).toBeTruthy()
    expect(await names(r.id)).toEqual(['receive.paid'])
    expect((await paid(r.id, hash())).code).toBe('receive_closed')
    expect((await call('POST', `/receives/${r.id}/cancel`)).json.code).toBe('not_cancellable')
  })

  it('pays one request only, however it is written and whichever app asks', async () => {
    const [a, b, c, h] = [await open(), await open(), await open({}, KEY2), hash()]
    chain[h] = { mon: '9' }
    expect((await paid(a.id, h)).receive).toMatchObject({ status: 'paid', paidAmount: '9' })
    expect((await paid(b.id, `0x${h.slice(2).toUpperCase()}`)).code).toBe('payment_used')
    expect((await paid(c.id, h, KEY2)).code).toBe('payment_used')
    expect((await get(b.id)).status).toBe('awaiting_payment')
  })

  it('that is not this one is refused with the reason, and the right one still counts', async () => {
    const r = await open({ payer: PAYER })
    const why = async (t: Tx) => {
      const h = hash()
      chain[h] = t
      const { receive } = await paid(r.id, h)
      expect([receive.status, receive.txHash]).toEqual(['awaiting_payment', null])
      return receive.error as string
    }
    expect(await why({ mon: '1.4' })).toContain('Only 1.4 MON arrived')
    expect(await why({ mon: '2', to: PAYER, from: SHOP })).toContain('did not pay MON')
    expect(await why({ mon: '2', from: `0x${'33'.repeat(20)}` })).toContain('did not come from')
    expect(await why({ mon: '2', ok: false })).toContain('failed')
    expect(await why({ mon: '2', ago: 3600 })).toContain('before this request')
    const h = hash()
    chain[h] = { mon: '1.5' }
    expect((await paid(r.id, h)).receive.status).toBe('paid')
    expect(await names(r.id)).toEqual([...Array(5).fill('receive.rejected'), 'receive.paid'])
  })

  it('can be named again with a new hash, and a node that is down changes nothing', async () => {
    const [r, stuck, faster] = [await open(), hash(), hash()]
    await paid(r.id, stuck)
    down = true
    expect((await paid(r.id, faster)).receive).toMatchObject({ status: 'confirming', txHash: faster })
    await tick()
    expect((await get(r.id)).status).toBe('confirming')
    down = false
    chain[faster] = { mon: '1.5' }
    await tick()
    expect((await get(r.id)).status).toBe('paid')
    // The first hash was let go.
    chain[stuck] = { mon: '1.5' }
    expect((await paid((await open()).id, stuck)).receive.status).toBe('paid')
  })

  it('never seen is given up on after an hour', async () => {
    const [r, h] = [await open(), hash()]
    await paid(r.id, h)
    await ctx.db.query(`update app_receives set submitted_at = now() - interval '61 minutes' where id = $1`, [r.id])
    await tick()
    expect(await get(r.id)).toMatchObject({ status: 'awaiting_payment', txHash: null })
    expect((await get(r.id)).error).toContain('has not shown')
  })
})

describe('a request nobody paid', () => {
  it('is cancelled once, and then takes no payment', async () => {
    const r = await open()
    for (const _ of [1, 2]) expect((await call('POST', `/receives/${r.id}/cancel`)).json.receive.status).toBe('cancelled')
    expect((await paid(r.id, hash())).code).toBe('receive_closed')
    expect(await names(r.id)).toEqual(['receive.cancelled'])
    const busy = await open()
    await paid(busy.id, hash())
    expect((await call('POST', `/receives/${busy.id}/cancel`)).json.code).toBe('not_cancellable')
  })

  it('expires once, and a late payment still counts', async () => {
    const [r, h] = [await open(), hash()]
    await ctx.db.query(`update app_receives set expires_at = now() - interval '1 minute' where id = $1`, [r.id])
    expect((await get(r.id)).status).toBe('expired')
    await tick()
    await tick()
    chain[h] = { mon: '1' }
    expect((await paid(r.id, h)).receive.status).toBe('expired')
    const right = hash()
    chain[right] = { mon: '1.5' }
    expect((await paid(r.id, right)).receive.status).toBe('paid')
    expect(await names(r.id)).toEqual(['receive.expired', 'receive.rejected', 'receive.paid'])
  })
})
