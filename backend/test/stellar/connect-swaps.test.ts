/** Klyro Connect swaps: what is refused before a deposit address is shown, one swap per key, and what the app hears as it moves. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { createApp } from '../../src/app'
import { bridgeInTick } from '../../src/service/stellar/bridge-in'
import { migrate } from '../../src/data/migrate'
import { flush, logStream } from '../../src/data/log-sink'
import { developers } from '../../src/service/admin/developers'
import { hashKey } from '../../src/service/connect/connect'
import { stellarNet } from '../../src/service/stellar/net'
import { swapsTick } from '../../src/service/connect/swaps'
import { bridgeTick, fundBridge } from '../../src/service/stellar/bridge'

const pay = vi.hoisted(() => vi.fn())
vi.mock('../../src/service/stellar/core', async (orig) => ({ ...(await orig<typeof import('../../src/service/stellar/core')>()), paymasterTransfer: pay }))

const [APP, OTHER] = ['app_swaptest', 'app_swapother']
const HOOK = 'https://example.com/swap-hook'
const KEY = `klyro_test_${'w'.repeat(32)}`
const KEY2 = `klyro_test_${'v'.repeat(32)}`
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7'
const SOL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const G = Keypair.random().publicKey()
const PAYMASTER = Keypair.random()
const WALLET = StrKey.encodeContract(Keypair.random().rawPublicKey())
const tokens = [
  { assetId: 'xlm-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7, price: 1 },
  { assetId: 'xlm', blockchain: 'stellar', symbol: 'XLM', decimals: 7, price: 0.2 },
  { assetId: 'mon', blockchain: 'monad', symbol: 'MON', decimals: 18, price: 0.01 },
  { assetId: 'sol', blockchain: 'sol', symbol: 'SOL', decimals: 9, price: 200 },
]
const quotes: Record<string, any>[] = []
const made = new Set<string>()
const address = (stellar: boolean) => {
  n++
  const a = stellar ? Keypair.random().publicKey() : `dep-${Date.now()}-${n}`
  made.add(a)
  return a
}
let refuse: string | null = null
let usdOut = '9.9'
let bridge: Record<string, any> = { status: 'PENDING_DEPOSIT' }
let horizon: { asset_code: string; asset_issuer: string }[] | null = null
let ctx: Ctx
let app: ReturnType<typeof createApp>
let n = 0

const call = async (method: string, path: string, body?: unknown, key = KEY) => {
  const r = await app.request(`/v1/connect${path}`, { method, headers: { 'x-klyro-key': key, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const ask = (over: Record<string, unknown> = {}) => ({ from: { chain: 'monad', asset: 'MON' }, to: { chain: 'sol', asset: 'SOL', address: SOL }, amount: '1000.5', refundTo: EVM, ...over })
const open = async (over: Record<string, unknown> = {}) => (await call('POST', '/swaps', { ...ask(over), idempotencyKey: `swap-key-${Date.now()}-${++n}` })).json.swap
const heard = async (id: string) => {
  const { rows } = await ctx.db.query('select payload from webhook_deliveries where url = $1 order by id', [HOOK])
  return rows.map((x) => (typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload)).filter((x) => x.data.id === id)
}
const names = async (id: string) => (await heard(id)).map((x) => x.event)
/** Closed swaps are only looked at every 10 minutes. */
const later = (id: string) => ctx.db.query("update app_swaps set checked_at = now() - interval '11 minutes' where id = $1", [id])
const clean = async () => {
  await ctx.db.query('delete from webhook_deliveries where url = $1', [HOOK])
  for (const t of ['app_swaps', 'dev_usage']) await ctx.db.query(`delete from ${t} where app_id = any($1)`, [[APP, OTHER]])
  await ctx.db.query('delete from bridge_in_orders where address = $1', [WALLET])
  await ctx.db.query('delete from bridge_orders where via_app_id = any($1)', [[APP, OTHER]])
  await ctx.db.query('delete from stellar_accounts where address = $1', [WALLET])
  await ctx.db.query('delete from dev_apps where id = any($1)', [[APP, OTHER]])
}

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    if (u.pathname === '/v0/tokens') return Response.json(tokens)
    if (u.pathname === '/v0/quote') {
      const b = JSON.parse(String(init!.body))
      quotes.push(b)
      if (refuse) return Response.json({ message: refuse }, { status: 400 })
      return Response.json({ quote: { amountIn: b.amount, amountInUsd: '10', amountOut: '49500000', amountOutUsd: usdOut, minAmountOut: '49000000', timeEstimate: 30, ...(b.dry ? {} : { depositAddress: address(b.depositMode === 'MEMO'), ...(b.depositMode === 'MEMO' ? { depositMemo: String(n) } : {}) }) } })
    }
    if (u.pathname === '/v0/deposit/submit') return Response.json({})
    // Other tests leave open orders in a shared database: only this file's deposits are ever paid.
    if (u.pathname === '/v0/status') return Response.json(made.has(u.searchParams.get('depositAddress')!) ? bridge : { status: 'PENDING_DEPOSIT' })
    if (u.pathname.startsWith('/accounts/')) return horizon ? Response.json({ balances: horizon }) : Response.json({}, { status: 404 })
    if (u.pathname.endsWith('/effects')) return Response.json({ _embedded: { records: [{ type: 'account_credited', account: PAYMASTER.publicKey(), asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer, amount: '4.9500000' }] } })
    if (u.host === 'api.stellar.expert') return Response.json({ _embedded: { records: [] } })
    throw new Error(`unexpected request to ${u.host}${u.pathname}`)
  }) as typeof fetch
  ctx = await testCtx({ STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: PAYMASTER.secret(), STELLAR_BRIDGE_FEE_BPS: '30', CROSS_CHAIN_FLAT_FEE_USDC: '0.1', STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test', STELLAR_RPC_URL: 'http://127.0.0.1:9' }, { fetch: fake })
  await migrate(ctx.db)
  app = createApp(ctx)
  await clean()
  for (const [id, k] of [[APP, KEY], [OTHER, KEY2]]) await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret, webhook_url) values ($1,$2,$3,$4,$5,$6,$7,$8)', [id, G, 'Swap test', [], hashKey(k), 'klyro_test_www', 'whsec_x', HOOK])
  await ctx.db.query("insert into stellar_accounts (address, network, public_key, credential_id) values ($1, $3, $2, 'cred')", [WALLET, Buffer.alloc(33, 7), stellarNet(ctx)!.name])
})
afterAll(async () => {
  await clean()
  await app.close()
  await closeCtx(ctx)
})
beforeEach(() => {
  quotes.length = 0
  refuse = null
  usdOut = '9.9'
  horizon = [{ asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer }]
  bridge = { status: 'PENDING_DEPOSIT' }
})

describe('asking for a swap', () => {
  it('lists coins and prices any pair without opening anything', async () => {
    expect((await call('GET', '/swaps/assets')).json.items).toContainEqual({ chain: 'monad', chainName: 'Monad', asset: 'MON', decimals: 18 })
    const { json } = await call('POST', '/swaps/quote', ask())
    expect(json.quote).toMatchObject({ from: { amount: '1000.5' }, to: { address: SOL, expectedAmount: '0.0495', minAmount: '0.049' }, klyroFeeUsdc: '0' })
    expect(quotes[0]).toMatchObject({ dry: true, originAsset: 'mon', destinationAsset: 'sol', amount: '1000500000000000000000', refundTo: EVM, recipient: SOL })
    expect((await ctx.db.query('select 1 from app_swaps where app_id = $1', [APP])).rowCount).toBe(0)
  })

  it('refuses what would lose money before the bridge is asked', async () => {
    const code = async (over: Record<string, unknown>) => (await call('POST', '/swaps/quote', ask(over))).json.code
    expect(await code({ to: { chain: 'sol', asset: 'SOL', address: EVM } })).toBe('bad_address')
    expect(await code({ refundTo: SOL })).toBe('bad_address')
    expect(await code({ refundTo: '0x52908400098527886E0F7030069857D2E4169Ee7' })).toBe('bad_address')
    expect(await code({ to: { chain: 'stellar', asset: 'USDC', address: StrKey.encodeContract(Keypair.random().rawPublicKey()) } })).toBe('bad_address')
    expect(await code({ from: { chain: 'monad', asset: 'DOGE' } })).toBe('unsupported_asset')
    expect((await call('POST', '/swaps/quote', ask({ to: { chain: 'monad', asset: 'MON', address: EVM } }))).status).toBe(400)
    const toStellar = { to: { chain: 'stellar', asset: 'USDC', address: G } }
    horizon = []
    expect(await code(toStellar)).toBe('no_trustline')
    horizon = null
    expect(await code(toStellar)).toBe('bad_address')
    for (const amount of ['0', '-1', '1e5', '1.0000000000000000001']) expect((await call('POST', '/swaps/quote', ask({ amount }))).status, amount).toBe(400)
    expect(quotes).toHaveLength(0)
  })

  it('says plainly why the bridge refused, and refuses a bad price', async () => {
    refuse = 'Amount is too low for bridge, try at least 450046185360575274795'
    expect((await call('POST', '/swaps/quote', ask())).json).toMatchObject({ code: 'below_minimum', error: expect.stringContaining('450.046185360575274795 MON') })
    refuse = 'No liquidity available'
    expect((await call('POST', '/swaps/quote', ask())).json.code).toBe('no_liquidity')
    refuse = null
    usdOut = '6'
    expect((await call('POST', '/swaps/quote', ask())).json).toMatchObject({ code: 'poor_price', error: expect.stringContaining('40%') })
  })
})

describe('a developer\'s failed call', () => {
  it('reaches Admin with the app and the reason, and without emails or long numbers', async () => {
    const lines: Record<string, any>[] = []
    const info = ctx.log.info.bind(ctx.log)
    ctx.log.info = ((o: Record<string, any>, m: string) => (m === 'request' && lines.push(o), info(o, m))) as typeof ctx.log.info
    await call('POST', '/swaps/quote', ask({ from: { chain: 'monad', asset: 'DOGE' } }))
    await call('POST', '/swaps/quote', ask({ from: { chain: 'monad', asset: '1234567890' } }))
    await call('GET', '/swaps/assets')
    ctx.log.info = info
    expect(lines[0]).toMatchObject({ app: APP, status: 400, code: 'unsupported_asset', reason: expect.stringContaining('DOGE on monad') })
    expect(lines[1]!.reason).toContain('[number] on monad')
    expect(lines[2]!.code).toBeUndefined()
    for (const l of lines) logStream.write(JSON.stringify({ level: 30, time: Date.now(), msg: 'request', ...l }))
    await flush(ctx.db)
    const mine = (await developers(ctx)).items.flatMap((o) => o.apps).find((a) => (a as { id?: string }).id === APP)!
    expect(mine.failures).toHaveLength(1)
    expect(mine.failures[0]).toMatchObject({ status: 400, code: 'unsupported_asset', count: 2, path: '/v1/connect/swaps/quote' })
    await ctx.db.query("delete from server_logs where meta->>'app' = $1", [APP])
  })
})

describe('a swap', () => {
  it('opens once for a key, even when asked twice at the same time, and is private to its app', async () => {
    const body = { ...ask(), idempotencyKey: `swap-same-${Date.now()}`, customerRef: 'user_1', metadata: { a: 1 } }
    const both = await Promise.all([call('POST', '/swaps', body), call('POST', '/swaps', body)])
    const again = await call('POST', '/swaps', { ...body, amount: '5' })
    expect(new Set([...both, again].map((r) => r.json.swap.id)).size).toBe(1)
    expect(again.json).toMatchObject({ replayed: true, swap: { status: 'awaiting_deposit', customerRef: 'user_1', metadata: { a: 1 }, deposit: { amount: '1000.5', memo: null } } })
    expect((await call('GET', `/swaps/${again.json.swap.id}`, undefined, KEY2)).status).toBe(404)
    expect((await call('GET', '/swaps?customerRef=user_1')).json.items).toHaveLength(1)
    expect((await call('GET', '/swaps', undefined, KEY2)).json.items).toHaveLength(0)
  })

  it('gives a memo when the user pays on Stellar', async () => {
    const s = await open({ from: { chain: 'stellar', asset: 'USDC' }, amount: '10', refundTo: G })
    expect(quotes.at(-1)).toMatchObject({ depositMode: 'MEMO', amount: '100000000' })
    expect(s.deposit.memo).toMatch(/^\d+$/)
  })

  it('is completed once, only when the delivery has a transaction', async () => {
    const s = await open()
    bridge = { status: 'SUCCESS', swapDetails: { originChainTxHashes: [{ hash: '0xin' }] } }
    await swapsTick(ctx)
    expect((await call('GET', `/swaps/${s.id}`)).json.swap.status).toBe('processing')
    bridge.swapDetails = { ...bridge.swapDetails, destinationChainTxHashes: [{ hash: 'solTx' }], amountOutFormatted: '0.0496' }
    await Promise.all([swapsTick(ctx), swapsTick(ctx), call('GET', `/swaps/${s.id}`)])
    expect((await call('GET', `/swaps/${s.id}`)).json.swap).toMatchObject({ status: 'completed', depositTx: '0xin', deliveredTx: 'solTx', to: { amount: '0.0496' } })
    expect(await names(s.id)).toEqual(['swap.processing', 'swap.completed'])
  })

  it('says when the money went back', async () => {
    const s = await open()
    bridge = { status: 'REFUNDED', swapDetails: { destinationChainTxHashes: [{ hash: '0xback' }], refundReason: 'PRICE' } }
    await swapsTick(ctx)
    expect((await heard(s.id)).map((x) => [x.event, x.data.refundTx, x.data.deliveredTx])).toEqual([['swap.refunded', '0xback', null]])
  })

  it('into a Klyro account is received by Klyro and credited, less the fee, once', async () => {
    const to = { chain: 'stellar', asset: 'USDC', address: WALLET }
    // 4.95 USDC less 0.3% and 0.10.
    expect((await call('POST', '/swaps/quote', ask({ to }))).json.quote).toMatchObject({ klyroFeeUsdc: '0.11485', to: { address: WALLET, expectedAmount: '4.83515' } })
    expect((await call('POST', '/swaps/quote', ask({ to: { ...to, asset: 'XLM' } }))).json.code).toBe('unsupported_asset')
    const s = await open({ to })
    expect(quotes.at(-1)).toMatchObject({ dry: false, recipient: PAYMASTER.publicKey(), refundTo: EVM })
    bridge = { status: 'SUCCESS', swapDetails: { originChainTxHashes: [{ hash: '0xin' }], destinationChainTxHashes: [{ hash: `arrived-${s.id}` }] } }
    pay.mockResolvedValue({ hash: 'creditTx', ledger: 1, feeCharged: '0' })
    await Promise.all([bridgeInTick(ctx), swapsTick(ctx)])
    await bridgeInTick(ctx)
    await swapsTick(ctx)
    expect(pay).toHaveBeenCalledTimes(1)
    expect(pay.mock.calls[0]!.slice(2, 4)).toEqual([WALLET, 48351500n])
    expect((await call('GET', `/swaps/${s.id}`)).json.swap).toMatchObject({ status: 'completed', depositTx: '0xin', deliveredTx: 'creditTx', to: { address: WALLET, amount: '4.83515' } })
    expect((await names(s.id)).at(-1)).toBe('swap.completed')
  })

  describe('out of a Klyro account', () => {
    const out = (over: Record<string, unknown> = {}) => ({ from: { chain: 'stellar', asset: 'USDC' }, to: { chain: 'monad', asset: 'MON', address: EVM }, amount: '10', refundTo: WALLET, ...over })
    const order = async (id: string) => (await ctx.db.query('select b.* from bridge_orders b join app_swaps s on s.bridge_out_id = b.id where s.id = $1', [id])).rows[0]

    it('is a payment request for the amount and the fee, with no deposit address', async () => {
      // 0.3% of 10 and 0.10.
      expect((await call('POST', '/swaps/quote', ask(out()))).json.quote).toMatchObject({ pay: { asset: 'USDC', amount: '10.13', fee: '0.13' }, likelySecs: 150 })
      const s = await open(out())
      expect(quotes.at(-1)).toMatchObject({ dry: false, depositMode: 'MEMO', amount: '100000000', refundTo: PAYMASTER.publicKey(), recipient: EVM })
      expect(s).toMatchObject({ deposit: null, refundTo: WALLET, pay: { asset: 'USDC', amount: '10.13', fee: '0.13' } })
      expect((await ctx.db.query('select status, to_address, amount from payment_requests where id = $1', [s.pay.requestId])).rows[0]).toEqual({ status: 'open', to_address: PAYMASTER.publicKey(), amount: '10.13' })
      expect((await call('POST', '/swaps/quote', ask(out({ to: { chain: 'stellar', asset: 'XLM', address: G } })))).json.code).toBe('unsupported_asset')
      expect((await call('POST', '/swaps/quote', ask(out({ refundTo: StrKey.encodeContract(Keypair.random().rawPublicKey()) })))).json.code).toBe('bad_address')
    })

    it('is paid once, belongs to whoever paid, and completes with its delivery', async () => {
      const s = await open(out())
      const payer = StrKey.encodeContract(Keypair.random().rawPublicKey())
      pay.mockReset()
      pay.mockResolvedValue({ hash: 'toBridge', ledger: 1, feeCharged: '0' })
      await ctx.db.query("update payment_requests set status = 'paid', paid_tx = 'userTx' where id = $1", [s.pay.requestId])
      await Promise.all([fundBridge(ctx, s.pay.requestId, payer), fundBridge(ctx, s.pay.requestId, payer)])
      expect(pay).toHaveBeenCalledTimes(1)
      expect(pay.mock.calls[0]![3]).toBe(100000000n)
      const o = await order(s.id)
      expect(o.address).toBe(payer)
      expect((await call('POST', `/swaps/${s.id}/cancel`)).json.code).toBe('not_cancellable')
      made.add(o.deposit_address)
      bridge = { status: 'SUCCESS', swapDetails: { destinationChainTxHashes: [{ hash: '0xmon' }], amountOutFormatted: '990' } }
      await Promise.all([bridgeTick(ctx), swapsTick(ctx)])
      await swapsTick(ctx)
      expect((await call('GET', `/swaps/${s.id}`)).json.swap).toMatchObject({ status: 'completed', depositTx: 'userTx', deliveredTx: '0xmon', to: { amount: '990' } })
      expect((await names(s.id)).at(-1)).toBe('swap.completed')
    })

    it('can be cancelled before it is paid, and then can not be', async () => {
      const s = await open(out())
      expect((await call('POST', `/swaps/${s.id}/cancel`)).json.swap).toMatchObject({ status: 'cancelled', error: expect.stringContaining('no longer') })
      expect((await ctx.db.query('select status from payment_requests where id = $1', [s.pay.requestId])).rows[0].status).toBe('cancelled')
      pay.mockReset()
      expect(await fundBridge(ctx, s.pay.requestId, WALLET)).toBeNull()
      await later(s.id)
      await swapsTick(ctx)
      expect(await names(s.id)).toEqual(['swap.cancelled'])
    })
  })

  it('can be cancelled until it is paid, and still follows a late payment', async () => {
    const s = await open()
    expect((await call('POST', `/swaps/${s.id}/cancel`)).json.swap.status).toBe('cancelled')
    bridge = { status: 'PROCESSING' }
    await later(s.id)
    await swapsTick(ctx)
    expect(await names(s.id)).toEqual(['swap.cancelled', 'swap.processing'])
    expect((await call('POST', `/swaps/${s.id}/cancel`)).json.code).toBe('not_cancellable')
  })

  it('expires unpaid, and a payment after that is not lost sight of', async () => {
    const s = await open()
    await ctx.db.query("update app_swaps set deadline = now() - interval '1 hour' where id = $1", [s.id])
    await swapsTick(ctx)
    expect((await call('GET', `/swaps/${s.id}`)).json.swap.status).toBe('expired')
    bridge = { status: 'REFUNDED', swapDetails: { destinationChainTxHashes: [{ hash: '0xlate' }] } }
    await swapsTick(ctx)
    expect(await names(s.id)).toEqual(['swap.expired'])
    await later(s.id)
    await swapsTick(ctx)
    expect(await names(s.id)).toEqual(['swap.expired', 'swap.refunded'])
  })
})
