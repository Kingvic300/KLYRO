/**
 * The developer console and webhooks: a slow or broken server delays only itself, is tried for days and can be sent to again; a
 * payout address needs the passkey; an app with open orders stays; every list has pages.
 */
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import type { MemoryProvider } from '../../src/gateway/email'
import { createApp } from '../../src/app'
import { migrate } from '../../src/data/migrate'
import { hashKey } from '../../src/service/connect/connect'
import { tellApp } from '../../src/service/connect/notify'
import { unpaidTick } from '../../src/service/connect/problems'
import { webhookTick } from '../../src/service/stellar/webhooks'
import { stellarNet, tokens } from '../../src/service/stellar/net'

const [APP, OTHER] = ['app_consoletest', 'app_consoleother']
const KEY = `klyro_test_${'c'.repeat(32)}`
const OWNER = Keypair.random().publicKey()
const HOOK = 'https://console.example/hook'
const SLOW = 'https://slow.example/hook'
const TOKEN = 'console-test-token'
const EXCHANGE = Keypair.random().publicKey()
const GOOD = Keypair.random().publicKey()
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

let ctx: Ctx
let app: Awaited<ReturnType<typeof createApp>>
/** What each server answers; a number of ms makes it hang first. */
let answers: Record<string, { status: number; wait?: number }> = {}
let got: { url: string; id: string; event: string; at: number }[] = []

const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/v1/stellar/accounts/${OWNER}/apps/${APP}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const connect = async (path: string) => {
  const r = await app.request(`/v1/connect${path}`, { headers: { 'x-klyro-key': KEY } })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const rows = async (appId = APP) => (await ctx.db.query('select * from webhook_deliveries where app_id = $1 order by id', [appId])).rows
const mails = () => (ctx.email as MemoryProvider).sent
const clean = async () => {
  await ctx.db.query('delete from webhook_deliveries where app_id = any($1)', [[APP, OTHER]])
  await ctx.db.query(`delete from server_logs where meta->>'app' = $1`, [APP])
  await ctx.redis.del(`payouts:told:${APP}`)
  for (const t of ['onramp_orders', 'app_schedules', 'cashout_orders']) await ctx.db.query(`delete from ${t} where app_id = $1`, [APP])
  await ctx.redis.del(`wh:told:${APP}`, `wh:told:${APP}:lost`, `st:fresh:${sha(TOKEN)}`)
}
const naira = (id: string, status: string, at = 'now()') =>
  ctx.db.query(
    `insert into onramp_orders (id, address, network, customer_ref, linq_order_id, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, status, app_id, app_customer_ref, created_at)
     values ($1,$2,'testnet','r',$1,'2','0.01','1.99','3000','1500','B','1','N', now() + interval '30 minutes', $3, $4, 'user_1', ${at})`,
    [id, OWNER, status, APP],
  )

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    const a = answers[String(url)]
    if (a) {
      if (a.wait) await new Promise((r) => setTimeout(r, a.wait))
      const h = init!.headers as Record<string, string>
      got.push({ url: String(url), id: h['x-klyro-delivery'], event: h['x-klyro-event'], at: Date.now() })
      return new Response('', { status: a.status })
    }
    if (u.host.startsWith('horizon')) return Response.json({ balances: [{ asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer }] })
    if (u.host === 'api.stellar.expert') return Response.json({ _embedded: { records: [{ address: EXCHANGE, name: 'Test Exchange' }] } })
    throw new Error(`unexpected request to ${u.host}${u.pathname}`)
  }) as typeof fetch
  ctx = await testCtx({ STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: Keypair.random().secret() }, { fetch: fake })
  await migrate(ctx.db)
  app = await createApp(ctx)
  await clean()
  await ctx.db.query('delete from dev_apps where id = any($1)', [[APP, OTHER]])
  await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret, webhook_url) values ($1,$3,$4,$5,$6,$7,$8,$9), ($2,$3,$4,$5,$10,$7,$11,$12)', [APP, OTHER, OWNER, 'Console test', [], hashKey(KEY), 'klyro_test_c', 'whsec_c', HOOK, 'otherhash', 'whsec_o', SLOW])
  await ctx.db.query('insert into stellar_emails (address, email, verified_at) values ($1, $2, now())', [OWNER, 'dev@example.com'])
})
afterAll(async () => {
  await clean()
  await ctx.db.query('delete from dev_apps where id = any($1)', [[APP, OTHER]])
  await ctx.db.query('delete from stellar_emails where address = $1', [OWNER])
  await closeCtx(ctx)
})
beforeEach(async () => {
  await clean()
  await ctx.redis.del('st:memoRequired')
  await ctx.redis.set(`st:tok:${sha(TOKEN)}`, OWNER, 'EX', 600)
  await ctx.db.query('update dev_apps set revoked_at = null, webhook_url = $2, settlement_address = null where id = $1', [APP, HOOK])
  answers = { [HOOK]: { status: 200 }, [SLOW]: { status: 200 } }
  got = []
  mails().length = 0
})

describe('sending webhooks', () => {
  it("does not let one app's slow server hold up another's", async () => {
    answers[SLOW] = { status: 200, wait: 1500 }
    const start = Date.now()
    for (let i = 0; i < 3; i++) await tellApp(ctx, ctx.db, OTHER, 'naira.order.delivered', { id: `s${i}` })
    await tellApp(ctx, ctx.db, APP, 'naira.order.delivered', { id: 'a' })
    await webhookTick(ctx)
    expect(got.find((x) => x.url === HOOK)!.at - start).toBeLessThan(1000)
    expect((await rows()).map((d) => d.status)).toEqual(['delivered'])
  })

  it('keeps the order of one app, and leaves the rest for later when its server fails', async () => {
    for (const e of ['received', 'delivered']) await tellApp(ctx, ctx.db, APP, `naira.order.${e}`, { id: 'a' })
    await webhookTick(ctx)
    expect(got.map((x) => x.event)).toEqual(['naira.order.received', 'naira.order.delivered'])
    answers[HOOK] = { status: 500 }
    got = []
    for (const id of ['b', 'c']) await tellApp(ctx, ctx.db, APP, 'naira.order.delivered', { id })
    await webhookTick(ctx)
    expect(got).toHaveLength(1)
    expect((await rows()).slice(2).map((d) => [d.status, d.attempts])).toEqual([['pending', 1], ['pending', 0]])
  })

  it('tries for about three days, emails the developer once early and once at the end, then can be sent again', async () => {
    answers[HOOK] = { status: 503 }
    await tellApp(ctx, ctx.db, APP, 'naira.order.delivered', { id: 'onr_1' })
    let waited = 0
    let tries = 0
    for (; tries < 60; tries++) {
      await ctx.db.query('update webhook_deliveries set next_at = now() where app_id = $1', [APP])
      await webhookTick(ctx)
      const d = (await rows())[0]
      if (d.status === 'dead') break
      waited += (new Date(d.next_at).getTime() - Date.now()) / 3600_000
    }
    expect(waited).toBeGreaterThan(66)
    expect(waited).toBeLessThan(80)
    expect(mails().map((m) => [m.to, m.subject])).toEqual([
      ['dev@example.com', "Console test is not taking Klyro's webhooks"],
      ['dev@example.com', 'Klyro stopped sending a webhook to Console test'],
    ])
    const { items } = (await call('GET', '/webhooks?failed=1')).json
    expect(items).toMatchObject([{ event: 'naira.order.delivered', subject: 'onr_1', status: 'failed', error: 'HTTP 503', nextAt: null }])
    answers[HOOK] = { status: 200 }
    expect((await call('POST', '/webhooks/resend', { delivery: items[0].id })).json.sent).toBe(1)
    await webhookTick(ctx)
    expect(got.at(-1)!.id).toBe(items[0].id)
    expect((await call('GET', '/webhooks')).json.items[0].status).toBe('delivered')
    expect((await call('POST', '/webhooks/resend', { delivery: items[0].id })).status).toBe(404)
  })

  it("never shows or resends another app's webhooks", async () => {
    await tellApp(ctx, ctx.db, OTHER, 'naira.order.delivered', { id: 'x' })
    const [d] = await rows(OTHER)
    expect((await call('GET', '/webhooks')).json.items).toEqual([])
    expect((await call('POST', '/webhooks/resend', { delivery: String(d.id) })).status).toBe(404)
  })

  it('sends what is waiting to a new address', async () => {
    await tellApp(ctx, ctx.db, APP, 'naira.order.delivered', { id: 'a' })
    answers['https://new.example/hook'] = { status: 200 }
    expect((await call('PUT', '', { webhookUrl: 'https://new.example/hook' })).status).toBe(200)
    await webhookTick(ctx)
    expect(got.map((x) => x.url)).toEqual(['https://new.example/hook'])
  })

  it('still tells a revoked app about the orders it had open', async () => {
    await ctx.db.query('update dev_apps set revoked_at = now() where id = $1', [APP])
    await tellApp(ctx, ctx.db, APP, 'naira.order.delivered', { id: 'a' })
    expect(await rows()).toHaveLength(1)
  })
})

describe('changing where the money goes', () => {
  const put = (settlementAddress: string | null) => call('PUT', '', { settlementAddress })
  const saved = async () => (await ctx.db.query('select settlement_address as s from dev_apps where id = $1', [APP])).rows[0].s

  it('needs the passkey just now, and emails the owner', async () => {
    const no = await put(GOOD)
    expect([no.status, no.json.code, await saved()]).toEqual([403, 'confirm_identity', null])
    await ctx.redis.set(`st:fresh:${sha(TOKEN)}`, '1', 'EX', 300)
    expect((await put(GOOD)).status).toBe(200)
    expect(await saved()).toBe(GOOD)
    await expect.poll(() => mails().map((m) => m.subject)).toEqual(['Klyro security alert: Payout address changed for Console test'])
  })

  it('refuses an exchange address that needs a memo, and a token', async () => {
    await ctx.redis.set(`st:fresh:${sha(TOKEN)}`, '1', 'EX', 300)
    const ex = await put(EXCHANGE)
    expect([ex.status, ex.json.code]).toEqual([400, 'bad_address'])
    expect(ex.json.error).toContain('Test Exchange')
    expect((await put(tokens(stellarNet(ctx)!).USDC.contract)).json.code).toBe('bad_address')
    expect(await saved()).toBeNull()
  })
})

describe('problems', () => {
  let n = 0
  /** A payout opened `mins` ago, due 10 minutes later. */
  const payout = async (status: string, mins: number, error: string | null = null) => {
    const id = `cso_console${++n}`
    await ctx.db.query(
      `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, app_id, status, error, created_at)
       values ($1, $2, 'mainnet', '1000', '0.69', '1450', '1', 'B', '1234', 'N', '', now() - make_interval(mins => $3 - 10), $4, $5, $6, now() - make_interval(mins => $3))`,
      [id, OWNER, mins, APP, status, error],
    )
    return id
  }
  const seen = async () => (await call('GET', '/problems')).json
  const told = () => mails().map((m) => m.subject)

  it('emails the developer once when the last three payouts all expired unpaid', async () => {
    await payout('success', 600)
    const a = await payout('expired', 90)
    const b = await payout('expired', 60)
    await unpaidTick(ctx)
    expect([told(), (await seen()).unpaidPayouts]).toEqual([[], null])
    await payout('expired', 50, 'Cancelled. Do not pay the address: a coin sent there comes back as USDC.')
    await payout('awaiting_deposit', 5)
    await unpaidTick(ctx)
    expect(told()).toEqual([])
    const c = await payout('expired', 30)
    await unpaidTick(ctx)
    await unpaidTick(ctx)
    expect(told()).toEqual(['Payouts from Console test are expiring unpaid'])
    expect((await seen()).unpaidPayouts.ids).toEqual([c, b, a])
  })

  it('stays quiet once a payout goes through, and about old ones', async () => {
    for (const m of [90, 60, 30]) await payout('expired', m)
    await payout('success', 5)
    await unpaidTick(ctx)
    await ctx.db.query('delete from cashout_orders where app_id = $1', [APP])
    for (const d of [3, 4, 5]) await payout('expired', d * 1440)
    await unpaidTick(ctx)
    expect(told()).toEqual([])
  })

  it("lists the app's failed calls by mistake, and nobody else's", async () => {
    const log = (app: string, path: string) => ctx.db.query(`insert into server_logs (level, kind, message, method, path, status, meta) values ('info', 'request', 'x', 'GET', $2, 403, $1)`, [JSON.stringify({ app, code: 'not_shared', reason: 'Ask them to share it first.' }), path])
    await log(APP, `/v1/connect/accounts/${GOOD}/balance`)
    await log(APP, `/v1/connect/accounts/${EXCHANGE}/balance`)
    await log(OTHER, `/v1/connect/accounts/${GOOD}/history`)
    expect((await seen()).failures).toMatchObject([{ method: 'GET', path: '/accounts/:id/balance', status: 403, code: 'not_shared', reason: 'Ask them to share it first.', count: 2 }])
    await ctx.db.query(`delete from server_logs where meta->>'app' = $1`, [OTHER])
  })
})

describe('deleting an app', () => {
  it('waits for open orders, and goes through once they are done', async () => {
    await naira('onr_open', 'received')
    const no = await call('DELETE', '')
    expect([no.status, no.json.code]).toEqual([409, 'orders_open'])
    await ctx.db.query(`update onramp_orders set status = 'delivered' where id = 'onr_open'`)
    expect((await call('DELETE', '')).status).toBe(200)
  })
})

describe('lists', () => {
  it('gives every order once, a page at a time, even with equal times', async () => {
    for (let i = 0; i < 7; i++) await naira(`onr_p${i}`, 'delivered', i < 4 ? `'2026-12-01T00:00:00Z'` : `'2026-12-0${i}T00:00:00Z'`)
    const seen: string[] = []
    let before: string | null = null
    do {
      const r: any = (await connect(`/naira/orders?limit=3${before ? `&before=${before}` : ''}`)).json
      seen.push(...r.items.map((o: any) => o.id))
      before = r.before
    } while (before)
    expect(seen).toEqual(['onr_p6', 'onr_p5', 'onr_p4', 'onr_p3', 'onr_p2', 'onr_p1', 'onr_p0'])
    expect((await connect('/naira/orders?customerRef=nobody')).json).toEqual({ items: [], before: null })
    expect((await connect('/naira/orders?before=onr_none')).status).toBe(400)
  })
  it('works for every kind of list', async () => {
    for (const p of ['/swaps', '/bills', '/schedules', '/payouts/klyro']) expect([p, (await connect(p)).json]).toEqual([p, { items: [], before: null }])
  })
})
