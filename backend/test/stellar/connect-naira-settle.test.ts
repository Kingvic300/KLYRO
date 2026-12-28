/**
 * Klyro Connect naira orders delivered on another network (`settle`): what is refused before a bank account is shown, and that the
 * app hears `delivered` once and only when the money has arrived, on Sui, through the bridge, or back on Stellar.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
const client = { getBalance: vi.fn(), getTransaction: vi.fn(), executeTransaction: vi.fn() }
const net = { name: 'mainnet', client, sponsor: new Ed25519Keypair(), usdc: SUI_USDC }
const buildTransfer = vi.fn()
const pay = vi.fn()
vi.mock('../../src/gateway/sui', async (orig) => ({ ...(await orig<typeof import('../../src/gateway/sui')>()), suiNet: () => net, buildTransfer: (...a: unknown[]) => buildTransfer(...a) }))
vi.mock('@mysten/sui/transactions', async (orig) => ({ ...(await orig<typeof import('@mysten/sui/transactions')>()), Transaction: { from: () => ({ getDigest: async () => 'suiDigest1' }) } }))
vi.mock('../../src/service/stellar/core', async (orig) => ({ ...(await orig<typeof import('../../src/service/stellar/core')>()), paymasterTransfer: (...a: unknown[]) => pay(...a) }))
const { createApp } = await import('../../src/app')
const { migrate } = await import('../../src/data/migrate')
const { hashKey } = await import('../../src/service/connect/connect')
const { onrampTick, onrampWebhook } = await import('../../src/service/stellar/onramp')
const { bridgeTick } = await import('../../src/service/stellar/bridge')
const { stellarNet } = await import('../../src/service/stellar/net')
const { orderKey } = await import('../../src/service/sui/buy-direct')

const APP = 'app_settletest'
const HOOK = 'https://example.com/settle-hook'
const KEY = `klyro_test_${'s'.repeat(32)}`
const OWNER = Keypair.random().publicKey()
const PAYMASTER = Keypair.random()
const DEPOSIT = Keypair.random().publicKey()
const CUSTOMER = Keypair.random().publicKey()
const SUI = `0x${'Ab'.repeat(32)}`
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7'
const TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const tokens = [
  { assetId: 'xlm-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7, price: 1 },
  { assetId: 'sui-usdc', blockchain: 'sui', symbol: 'USDC', decimals: 6, price: 1, contractAddress: SUI_USDC },
  { assetId: 'base-usdc', blockchain: 'base', symbol: 'USDC', decimals: 6, price: 1, contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
  { assetId: 'tron-usdt', blockchain: 'tron', symbol: 'USDT', decimals: 6, price: 1, contractAddress: TRON },
  { assetId: 'btc', blockchain: 'btc', symbol: 'BTC', decimals: 8, price: 100_000 },
]
const asked: Record<string, any>[] = []
const quotes: Record<string, any>[] = []
let linqStatus = 'awaiting payment'
let bridge: { status: string; swapDetails?: Record<string, unknown> } = { status: 'PROCESSING' }
let route = true
let emailHolder = ''
/** What Horizon says about a G account: its balances, or 404 when null. */
let trust: { asset_code: string; asset_issuer: string }[] | null | 'down' = null
let ctx: Ctx
let app: Awaited<ReturnType<typeof createApp>>
let n = 0

const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/v1/connect${path}`, { method, headers: { 'x-klyro-key': KEY, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const order = (settle?: unknown, amountNgn = 3000) => call('POST', '/naira/orders', { customerRef: 'user_1', amountNgn, idempotencyKey: `settle-order-${++n}`, metadata: { n }, settle })
const get = async (id: string) => (await call('GET', `/naira/orders/${id}`)).json.order
const hooks = async (id: string) => {
  const { rows } = await ctx.db.query('select payload from webhook_deliveries where url = $1 order by id', [HOOK])
  return rows.map((x) => (typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload)).filter((x) => x.data.id === id)
}
const names = async (id: string) => (await hooks(id)).map((x) => x.event.replace('naira.order.', ''))
const clean = async () => {
  await ctx.db.query('delete from webhook_deliveries where url = $1', [HOOK])
  for (const t of ['onramp_orders', 'connect_naira_customers', 'dev_usage']) await ctx.db.query(`delete from ${t} where app_id = $1`, [APP])
  await ctx.db.query('delete from bridge_orders where address = $1', [OWNER])
  await ctx.db.query('delete from dev_apps where id = $1', [APP])
}

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    const b = init?.body ? JSON.parse(String(init.body)) : null
    if (u.pathname === '/onramprate') return Response.json(1500)
    if (u.pathname === '/b2b/customers') return Response.json({ message: `This email is already registered under customerRef "${emailHolder}"` }, { status: 422 })
    if (u.pathname === '/b2b/onramp') {
      asked.push(b)
      return Response.json({ orderId: `linq-${Date.now()}-${++n}`, accountNumber: '9876543210', bankName: 'Wema Bank', amountNgn: b.amountStableCoin * b.rate + 50, amountStableCoin: b.amountStableCoin, fee: 50, expiresAt: new Date(Date.now() + 1800_000).toISOString(), status: 'awaiting payment' })
    }
    if (u.pathname === '/b2b/onramp/status') return Response.json({ status: linqStatus })
    // Linq's 2 USDC to the paymaster: a new payment each time it is looked for.
    if (u.pathname.endsWith('/payments')) return Response.json({ _embedded: { records: [{ type: 'payment', to: PAYMASTER.publicKey(), from: DEPOSIT, asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer, transaction_hash: `in-${Date.now()}-${++n}`, created_at: new Date().toISOString(), amount: '2.0000000' }] } })
    if (u.host.startsWith('horizon')) return trust === 'down' ? new Response('', { status: 503 }) : trust ? Response.json({ balances: trust }) : new Response('{}', { status: 404 })
    if (u.pathname === '/v0/tokens') return Response.json(tokens)
    if (u.pathname === '/v0/quote') {
      quotes.push(b)
      if (!route) return Response.json({ message: 'no route' }, { status: 400 })
      if (BigInt(b.amount) < 10_000_000n) return Response.json({ message: 'Amount is too low for bridge, try at least 10000000' }, { status: 400 })
      return Response.json({ quote: { amountOut: '1900000', minAmountOut: '1880000', timeEstimate: 60, ...(b.dry ? {} : { depositAddress: DEPOSIT, depositMemo: String(++n), deadline: new Date(Date.now() + 3600_000).toISOString() }) } })
    }
    if (u.pathname === '/v0/deposit/submit') return Response.json({})
    if (u.pathname === '/v0/status') return Response.json(bridge)
    throw new Error(`unexpected request to ${u.host}${u.pathname}`)
  }) as typeof fetch
  ctx = await testCtx(
    { STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: PAYMASTER.secret(), LINQ_ENABLED: '1', LINQ_API_KEY: 'k', LINQ_API_URL: 'http://linq.test', STELLAR_ONRAMP_FEE_BPS: '50', STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test' },
    { fetch: fake },
  )
  await migrate(ctx.db)
  app = await createApp(ctx)
  await clean()
  await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret, webhook_url) values ($1,$2,$3,$4,$5,$6,$7,$8)', [APP, OWNER, 'Settle test', [], hashKey(KEY), 'klyro_test_sss', 'whsec_x', HOOK])
  await ctx.db.query(`insert into connect_naira_customers (app_id, customer_ref, linq_ref, first_name, last_name, email, phone, verified_at) values ($1,'user_1','kly_settle','A','B','a@example.com','08012345678', now())`, [APP])
})
afterAll(async () => {
  await clean()
  await closeCtx(ctx)
})
beforeEach(() => {
  asked.length = 0
  quotes.length = 0
  linqStatus = 'awaiting payment'
  bridge = { status: 'PROCESSING' }
  route = true
  vi.clearAllMocks()
  pay.mockImplementation(async () => ({ hash: `paid-${++n}`, ledger: 1, feeCharged: '0' }))
  buildTransfer.mockResolvedValue(new Uint8Array([1, 2, 3]))
  client.getTransaction.mockRejectedValue(new Error('not found'))
  client.executeTransaction.mockResolvedValue({ $kind: 'Transaction', Transaction: { status: { success: true } } })
})

describe('registering an email Linq already has', () => {
  const register = () => call('POST', '/naira/customers', { customerRef: 'user_2', firstName: 'A', lastName: 'B', email: 'a@example.com', phone: '08012345678', nin: '11111111111' })

  it("names the app's own customer, and never anyone else's", async () => {
    emailHolder = 'kly_settle'
    const own = await register()
    expect([own.status, own.json.code]).toEqual([409, 'email_in_use'])
    expect(own.json.error).toContain('customerRef "user_1"')
    emailHolder = 'kla_someone_else'
    const other = await register()
    expect([other.status, other.json.code]).toEqual([409, 'email_in_use'])
    expect(other.json.error).not.toContain('kla_')
    expect((await call('GET', '/naira/customers/user_2')).json.verified).toBe(false)
  })
})

describe('choosing where a naira order is delivered', () => {
  it('lists the networks and coins, with the smaller limit on Bitcoin', async () => {
    const { items } = (await call('GET', '/naira/networks')).json
    expect(items.map((x: any) => `${x.chain}:${x.asset}`).sort()).toEqual(['base:USDC', 'btc:BTC', 'stellar:USDC', 'sui:USDC', 'tron:USDT'])
    expect(items.find((x: any) => x.chain === 'btc').maxNgn).toBe(ctx.cfg.BUY_NEW_ROUTE_MAX_NGN)
  })

  it('quotes what arrives and the fees, and orders nothing', async () => {
    const { status, json } = await call('GET', `/naira/quote?amountNgn=3000&chain=base&address=${EVM}`)
    expect(status).toBe(200)
    // 2 USDC: 0.01 buy fee, 0.06 to cross, 1.93 into the bridge, 1.90 out.
    expect(json).toMatchObject({ rate: 1500, amountUsdc: '2', feeUsdc: '0.07', networkFeeUsdc: '0.03', settle: { chain: 'base', asset: 'USDC', address: EVM, expectedAmount: '1.9', minAmount: '1.88' } })
    expect(quotes.every((q) => q.dry)).toBe(true)
    expect(asked).toEqual([])
  })

  it('an older app that leaves settle out: still paid on Stellar, and warned every time', async () => {
    await ctx.db.query('update dev_apps set settle_required = false where id = $1', [APP])
    const body = { customerRef: 'user_1', amountNgn: 3000, idempotencyKey: `settle-old-${Date.now()}` }
    const r = await call('POST', '/naira/orders', body)
    expect(r.status).toBe(201)
    expect(r.json.warnings).toEqual([{ code: 'settle_missing', message: expect.stringContaining('not to your customer') }])
    expect((await call('POST', '/naira/orders', body)).json).toMatchObject({ replayed: true, warnings: [{ code: 'settle_missing' }] })
    expect(r.json.order.settle.to).toBe('app')
    await ctx.db.query('update dev_apps set settle_required = true where id = $1', [APP])
    expect(r.json.order).toMatchObject({ settleTo: OWNER, deliverUsdc: '1.99', feeUsdc: '0.01', settle: { chain: 'stellar', asset: 'USDC', address: OWNER, expectedAmount: '1.99', asRequested: true } })
    expect(asked[0]).toMatchObject({ walletAddress: PAYMASTER.publicKey(), coin: { stellar: true } })
    linqStatus = 'completed'
    await onrampTick(ctx)
    expect(await names(r.json.order.id)).toEqual(['delivered'])
  })

  it('refuses an order that does not say who gets the USDC, before a bank account exists', async () => {
    const r = await order()
    expect([r.status, r.json.code]).toEqual([400, 'settle_required'])
    expect(r.json.error).toContain("{ to: 'app' }")
    // Both at once, neither, or somebody unnamed is not a choice.
    for (const s of [{}, { to: 'user' }, { to: 'app', chain: 'sui', address: SUI }, { chain: 'sui' }]) expect((await order(s)).json.code).toBe('invalid_request')
    expect(asked).toEqual([])
  })

  it('pays the app when it says the money is its own, with no warning', async () => {
    const r = await order({ to: 'app' })
    expect(r.status).toBe(201)
    expect(r.json.warnings).toBeUndefined()
    expect(r.json.order).toMatchObject({ settleTo: OWNER, settle: { to: 'app', chain: 'stellar', address: OWNER, asRequested: true } })
    // Finished here, so later tests start with nothing open.
    linqStatus = 'completed'
    await onrampTick(ctx)
    expect(pay.mock.calls.map((c) => c[2])).toEqual([OWNER])
    expect(await names(r.json.order.id)).toEqual(['delivered'])
  })

  it('checks a Stellar address before a bank account exists', async () => {
    const code = async (settle: unknown) => (await order(settle)).json.code
    const { tokens: held } = await import('../../src/service/stellar/net')
    trust = null
    expect(await code({ chain: 'stellar', address: CUSTOMER })).toBe('no_trustline')
    trust = []
    expect(await code({ chain: 'stellar', address: CUSTOMER })).toBe('no_trustline')
    trust = 'down'
    expect(await code({ chain: 'stellar', address: CUSTOMER })).toBe('unavailable')
    expect(await code({ chain: 'stellar', address: SUI })).toBe('bad_address')
    expect(await code({ chain: 'stellar', address: held(stellarNet(ctx)!).USDC.contract })).toBe('bad_address')
    expect(await code({ chain: 'stellar', asset: 'XLM', address: CUSTOMER })).toBe('unsupported_settlement')
    expect(asked).toEqual([])
  })

  it('refuses what could not be delivered, before a bank account exists', async () => {
    const code = async (settle: unknown, ngn?: number) => {
      const r = await order(settle, ngn)
      return [r.status, r.json.code]
    }
    const bad = [400, 'bad_address']
    expect(await code({ chain: 'sui', address: EVM })).toEqual(bad)
    expect(await code({ chain: 'sui', address: `0x${'0'.repeat(24)}${EVM.slice(2)}` })).toEqual(bad) // padded: nobody holds it
    expect(await code({ chain: 'base', address: SUI })).toEqual(bad)
    expect(await code({ chain: 'base', address: EVM.replace('52', '53') })).toEqual(bad) // one digit wrong: the checksum fails
    expect(await code({ chain: 'base', address: `0x${'0'.repeat(40)}` })).toEqual(bad)
    expect(await code({ chain: 'tron', asset: 'USDT', address: `${TRON.slice(0, -1)}u` })).toEqual(bad)
    expect(await code({ chain: 'tron', address: TRON })).toEqual([400, 'unsupported_settlement']) // no USDC on Tron
    expect(await code({ chain: 'dogecoin', address: TRON })).toEqual([400, 'unsupported_settlement'])
    expect(await code({ chain: 'base', address: EVM }, 1000)).toEqual([400, 'below_minimum'])
    expect(await code({ chain: 'sui', address: SUI }, 1_600_000)).toEqual([400, 'settle_limit'])
    expect(await code({ chain: 'btc', asset: 'BTC', address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq' }, 200_000)).toEqual([400, 'route_limit'])
    route = false
    expect((await order({ chain: 'base', address: EVM })).status).toBe(422)
    expect(asked).toEqual([])
  })
})

describe('delivering it', () => {
  it('USDC to a customer on Stellar: they are paid, not the app', async () => {
    trust = [{ asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer }]
    const { order: o } = (await order({ chain: 'stellar', address: CUSTOMER })).json
    expect(o).toMatchObject({ settleTo: CUSTOMER, deliverUsdc: '1.99', settle: { to: 'address', chain: 'stellar', address: CUSTOMER, asRequested: true } })
    linqStatus = 'completed'
    await Promise.all([onrampTick(ctx), onrampTick(ctx)])
    await onrampTick(ctx)
    expect(pay).toHaveBeenCalledTimes(1)
    expect(pay.mock.calls[0].slice(2, 4)).toEqual([CUSTOMER, 19_900_000n])
    expect(await get(o.id)).toMatchObject({ status: 'delivered', settleTo: CUSTOMER, settle: { to: 'address', asRequested: true }, error: null })
    expect(await names(o.id)).toEqual(['delivered'])
    const { transaction } = await import('../../src/service/admin/transactions')
    expect((await transaction(ctx, 'purchase', o.id)).summary.info.paid_to_app).toBeNull()
  })

  it('a customer who can no longer take USDC: the app is paid and told; no answer from Stellar diverts nothing', async () => {
    trust = [{ asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer }]
    const down = (await order({ chain: 'stellar', address: CUSTOMER })).json.order
    linqStatus = 'completed'
    trust = 'down'
    await onrampTick(ctx)
    expect(pay.mock.calls[0][2]).toBe(CUSTOMER)
    expect((await get(down.id)).settle.asRequested).toBe(true)

    linqStatus = 'awaiting payment'
    trust = [{ asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer }]
    const { order: o } = (await order({ chain: 'stellar', address: CUSTOMER })).json
    linqStatus = 'completed'
    trust = []
    await onrampTick(ctx)
    expect(pay.mock.calls[1][2]).toBe(OWNER)
    expect(await get(o.id)).toMatchObject({ status: 'delivered', settleTo: OWNER, settle: { to: 'app', asRequested: false } })
    expect((await get(o.id)).error).toContain('can no longer receive USDC')
    const { transaction } = await import('../../src/service/admin/transactions')
    expect((await transaction(ctx, 'purchase', o.id)).summary.info.paid_to_app).toBe('Settle test')
  })

  it('USDC on Sui: Linq pays the order’s own address, Klyro forwards it, the app hears once', async () => {
    const r = await order({ chain: 'sui', address: SUI })
    const o = r.json.order
    const own = orderKey(net as never, o.id).toSuiAddress()
    expect(o).toMatchObject({ settleTo: SUI.toLowerCase(), feeUsdc: '0.01', settle: { chain: 'sui', expectedAmount: '1.99' }, deliveredTx: null })
    expect(JSON.stringify(r.json)).not.toContain(own)
    expect(asked).toEqual([expect.objectContaining({ walletAddress: own, coin: { sui: true }, amountStableCoin: 2, rate: 1500 })])

    linqStatus = 'completed'
    client.getBalance.mockResolvedValue({ balance: { balance: '0' } })
    await onrampTick(ctx)
    expect((await get(o.id)).status).toBe('received')
    expect(buildTransfer).not.toHaveBeenCalled()
    client.getBalance.mockResolvedValue({ balance: { balance: '2000000' } })
    await onrampTick(ctx)
    await onrampTick(ctx)
    expect(client.executeTransaction).toHaveBeenCalledTimes(1)
    expect(buildTransfer).toHaveBeenCalledWith(net, own, SUI.toLowerCase(), 'USDC', 1_990_000n, { fee: { to: net.sponsor.toSuiAddress(), amount: 10_000n } })
    expect(await get(o.id)).toMatchObject({ status: 'delivered', deliveredTx: 'suiDigest1', settle: { chain: 'sui', asRequested: true } })
    expect(await names(o.id)).toEqual(['received', 'delivered'])
  })

  it('another network: `received` while it crosses, `delivered` only when it has arrived', async () => {
    const { order: o } = (await order({ chain: 'tron', asset: 'USDT', address: TRON })).json
    expect(o).toMatchObject({ feeUsdc: '0.07', deliverUsdc: '1.93', settle: { chain: 'tron', asset: 'USDT', address: TRON, expectedAmount: null } })
    linqStatus = 'completed'
    await onrampTick(ctx)
    expect(pay).toHaveBeenCalledTimes(1)
    expect(pay.mock.calls[0][3]).toBe(19_300_000n)
    expect(quotes.at(-1)).toMatchObject({ dry: false, destinationAsset: 'tron-usdt', recipient: TRON, amount: '19300000' })
    // The bridge has been paid; the money has not arrived.
    await bridgeTick(ctx)
    await onrampTick(ctx)
    expect(await get(o.id)).toMatchObject({ status: 'received', deliveredTx: null, settle: { expectedAmount: '1.9', minAmount: '1.88' } })
    expect(await names(o.id)).toEqual(['received'])

    bridge = { status: 'SUCCESS', swapDetails: { destinationChainTxHashes: [{ hash: 'tronTx1' }] } }
    await bridgeTick(ctx)
    await onrampTick(ctx)
    await onrampTick(ctx)
    expect(await get(o.id)).toMatchObject({ status: 'delivered', deliveredTx: 'tronTx1', settle: { chain: 'tron', asRequested: true }, error: null })
    expect(await names(o.id)).toEqual(['received', 'delivered'])
    expect(pay).toHaveBeenCalledTimes(1)
  })

  it('where Klyro can check the arrival itself, the bridge’s word is not enough', async () => {
    const { order: o } = (await order({ chain: 'base', address: EVM })).json
    linqStatus = 'completed'
    await onrampTick(ctx)
    bridge = { status: 'SUCCESS', swapDetails: { destinationChainTxHashes: [{ hash: '0xabc' }] } }
    await bridgeTick(ctx)
    await onrampTick(ctx)
    expect((await get(o.id)).status).toBe('received')
    await ctx.db.query('update bridge_orders set dest_verified_at = now() where address = $1 and dest_chain = $2', [OWNER, 'base'])
    await onrampTick(ctx)
    expect(await names(o.id)).toEqual(['received', 'delivered'])
  })

  it('a bridge that gives the money back: paid as USDC on Stellar, all fees for crossing returned, and it says so', async () => {
    const { order: o } = (await order({ chain: 'tron', asset: 'USDT', address: TRON })).json
    linqStatus = 'completed'
    await onrampTick(ctx)
    bridge = { status: 'REFUNDED', swapDetails: { refundedAmount: '19300000', refundReason: 'x' } }
    await bridgeTick(ctx)
    await onrampTick(ctx)
    expect(pay.mock.calls[1].slice(2, 4)).toEqual([OWNER, 19_900_000n])
    const got = await get(o.id)
    expect(got).toMatchObject({ status: 'delivered', settleTo: OWNER, deliverUsdc: '1.99', feeUsdc: '0.01', settle: { chain: 'stellar', asset: 'USDC', address: OWNER, expectedAmount: '1.99', asRequested: false } })
    expect(got.error).toContain('Stellar settlement address')
    expect(got.deliveredTx).toMatch(/^paid-/)
    expect(await names(o.id)).toEqual(['received', 'delivered'])
  })

  it('no route when the naira arrives: the same, without touching the bridge', async () => {
    const { order: o } = (await order({ chain: 'base', address: EVM })).json
    linqStatus = 'completed'
    route = false
    await onrampTick(ctx)
    expect(pay).toHaveBeenCalledTimes(1)
    expect(pay.mock.calls[0].slice(2, 4)).toEqual([OWNER, 19_900_000n])
    expect(await get(o.id)).toMatchObject({ status: 'delivered', settle: { chain: 'stellar', asRequested: false } })
    expect((await hooks(o.id)).at(-1)).toMatchObject({ event: 'naira.order.delivered', data: { settle: { chain: 'stellar', asRequested: false } } })
  })
})

describe('naira that arrives after the order expired', () => {
  const lapse = (id: string, ago: string) => ctx.db.query(`update onramp_orders set status = 'expired', expires_at = now() - $2::interval, late_checked_at = null where id = $1`, [id, ago])
  const row = async (id: string) => (await ctx.db.query('select * from onramp_orders where id = $1', [id])).rows[0]
  const expired = async (ago = '2 hours') => {
    const { order: o } = (await order({ to: 'app' })).json
    await lapse(o.id, ago)
    return o.id as string
  }

  it('is delivered once, and the app hears', async () => {
    const id = await expired()
    await onrampTick(ctx)
    expect(await row(id)).toMatchObject({ status: 'expired' })
    expect(pay).not.toHaveBeenCalled()

    linqStatus = 'completed'
    await onrampTick(ctx) // asked a moment ago: not again yet
    expect(pay).not.toHaveBeenCalled()
    await ctx.db.query(`update onramp_orders set late_checked_at = now() - interval '11 minutes' where id = $1`, [id])
    await Promise.all([onrampTick(ctx), onrampTick(ctx)])
    await onrampTick(ctx)
    expect(pay).toHaveBeenCalledTimes(1)
    expect(pay.mock.calls[0].slice(2, 4)).toEqual([OWNER, 19_900_000n])
    expect(await get(id)).toMatchObject({ status: 'delivered' })
    expect(await names(id)).toEqual(['delivered'])
    // The payment log takes it as a late payment, not as an error to review.
    const { transition } = await import('../../src/service/payments/lifecycle')
    expect(transition('EXPIRED', 'SUCCESS')).toEqual({ state: 'SUCCESS', refused: false })
  })

  it('follows a refund to the end and sends nothing', async () => {
    const id = await expired()
    linqStatus = 'processing: fiat refund'
    await onrampTick(ctx)
    expect((await row(id)).status).toBe('refunding')
    linqStatus = 'fiat refunded'
    await onrampTick(ctx)
    expect(await names(id)).toEqual(['refunding', 'refunded'])
    expect(pay).not.toHaveBeenCalled()
  })

  it('stays expired, quietly, when Linq says it failed or expired', async () => {
    const id = await expired()
    for (const s of ['failed', 'expired']) {
      linqStatus = s
      await lapse(id, '2 hours')
      await onrampTick(ctx)
    }
    expect((await row(id)).status).toBe('expired')
    expect(await names(id)).toEqual([])
  })

  it('stops asking after three days, but still listens to Linq', async () => {
    const id = await expired('4 days')
    linqStatus = 'completed'
    await onrampTick(ctx)
    expect(await row(id)).toMatchObject({ status: 'expired', late_checked_at: null })
    expect(await onrampWebhook(ctx, (await row(id)).linq_order_id)).toBe(true)
    expect((await row(id)).status).toBe('delivered')
    expect(pay).toHaveBeenCalledTimes(1)
  })

  it('sends nothing to an account that was deleted, and tells staff', async () => {
    const id = await expired()
    await ctx.db.query('update onramp_orders set app_id = null where id = $1', [id])
    linqStatus = 'completed'
    await onrampTick(ctx)
    const o = await row(id)
    expect(o.status).toBe('expired')
    expect(o.error).toContain('deleted')
    expect(pay).not.toHaveBeenCalled()
    const { findStuck } = await import('../../src/service/admin/stuck')
    expect((await findStuck(ctx)).some((x) => x.id === id)).toBe(true)
    await ctx.db.query('delete from onramp_orders where id = $1', [id])
  })
})
