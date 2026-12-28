/** Cashing out any coin: swapped to USDC, priced when it arrives, paid to the bank once, and given back when it can't be. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const PM = vi.hoisted(() => ({ kp: null as unknown as { publicKey(): string } }))
const sent = vi.hoisted(() => ({ list: [] as { to: string; units: bigint }[], error: null as Error | null }))
const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
vi.mock('../../src/service/stellar/memo-required', () => ({ memoRequired: async () => ({}) }))
vi.mock('../../src/service/stellar/net', async (orig) => {
  const { Keypair } = await import('@stellar/stellar-sdk')
  PM.kp = Keypair.random()
  return { ...(await orig<object>()), stellarNet: () => ({ name: 'testnet', xlmSac: 'CXLM', usdcSac: 'CUSDC', usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', denylist: new Set(), paymaster: PM.kp }) }
})
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  paymasterTransfer: async (_n: unknown, _sac: string, to: string, units: bigint) => {
    if (sent.error) throw sent.error
    sent.list.push({ to, units })
    return { hash: `pay${sent.list.length}` }
  },
}))
const { ConnectService } = await import('../../src/service/connect.service')
const { CashoutService } = await import('../../src/service/cashout.service')
const { bridgeInTick } = await import('../../src/service/stellar/bridge-in')
const { cashoutTick } = await import('../../src/service/stellar/cashout')
const { refuseExpiredAnswer } = await import('../../src/service/connect/problems')
const { priceNaira } = await import('../../src/service/stellar/cashout-any')
const { deriveBridgeIn, deriveCashout } = await import('../../src/service/ledger/ledger')

const APP = 'app_anycash'
const SETTLE = Keypair.random().publicKey()
const ME = 'C' + 'M'.repeat(55)
const LINQ_ACCOUNT = Keypair.random().publicKey()
const EVM = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
const PAYER = Keypair.random().publicKey()
const TOKENS = [
  { assetId: 'base-usdc', blockchain: 'base', symbol: 'USDC', decimals: 6 },
  { assetId: 'monad-mon', blockchain: 'monad', symbol: 'MON', decimals: 18 },
  { assetId: 'st-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7 },
  { assetId: 'st-xlm', blockchain: 'stellar', symbol: 'XLM', decimals: 7 },
]
const fresh = () => ({ status: 'PENDING_DEPOSIT', dest: null as string | null, got: '0', out: '200000000', min: '198000000', rate: 1500 as number | null, linqAsks: 0, orders: [] as any[], quotes: [] as any[], linq: 'processing', refuse: false })
let world = fresh()
let n = 0
const fakeFetch = (async (url: string, init?: RequestInit) => {
  const u = String(url)
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  if (u.endsWith('/v0/tokens')) return json(TOKENS)
  if (u.endsWith('/v0/quote')) {
    const q = JSON.parse(String(init!.body))
    world.quotes.push(q)
    return json({ quote: { amountIn: q.amount, amountOut: world.out, minAmountOut: world.min, timeEstimate: 40, ...(q.dry ? {} : { depositAddress: `0xdep${++n}`, ...(q.depositMode === 'MEMO' ? { depositMemo: String(n) } : {}) }) } })
  }
  if (u.includes('/v0/status')) return json({ status: world.status, swapDetails: { originChainTxHashes: world.status === 'PENDING_DEPOSIT' ? [] : [{ hash: 'cointx' }], destinationChainTxHashes: world.dest ? [{ hash: world.dest }] : [] } })
  if (u.includes('/effects')) return json({ _embedded: { records: [{ type: 'account_credited', account: PM.kp.publicKey(), amount: world.got, asset_code: 'USDC', asset_issuer: ISSUER }] } })
  if (u.includes('/payments')) return json({ _embedded: { records: [] } })
  if (/\/accounts\/G[A-Z2-7]{55}$/.test(u)) return json({ balances: [{}] })
  if (u.endsWith('/banks')) return json({ data: [{ name: 'GTBank', bank_code: '000013' }] })
  if (u.endsWith('/b2b/verifybank')) return json({ accountName: 'ADA OBI' })
  if (u.endsWith('/b2b/rate')) return world.rate ? json({ rate: world.rate }) : json({ message: 'down' }, 500)
  if (u.endsWith('/b2b/offramp')) {
    const b = JSON.parse(String(init!.body))
    world.orders.push(b)
    if (world.refuse) return json({ message: 'no' }, 400)
    return json({ id: `linq${world.orders.length}-${b.idempotencyKey}`, walletAddress: LINQ_ACCOUNT, coinType: `USDC:${ISSUER}`, chain: 'stellar', amountStableCoin: Math.ceil(+((b.amountNGN / world.rate!) * 100).toFixed(6)) / 100, amountNGN: b.amountNGN, rate: world.rate })
  }
  if (u.includes('/b2b/status')) return json({ status: world.linq })
  return json({ message: `not found: ${u}` }, 404)
}) as typeof fetch

describe('cashing out any coin', () => {
  let ctx: Ctx, svc: InstanceType<typeof ConnectService>, wallet: InstanceType<typeof CashoutService>
  const app = { id: APP } as any
  const res = { status: vi.fn() } as any
  const read = (b: unknown) => ((s: { parse(x: unknown): unknown }) => s.parse(b)) as any
  const BANK = { bankCode: '000013', accountNumber: '0123456789' }
  const base = { chain: 'base', asset: 'USDC', amount: '20', refundTo: EVM }
  const clear = async () => {
    await ctx.db.query('delete from webhook_deliveries where url = $1', ['https://shop.test/hook']).catch(() => {})
    await ctx.db.query('delete from cashout_orders where app_id = $1 or address = $2', [APP, ME])
    await ctx.db.query('delete from bridge_in_orders where address in ($1, $2)', [SETTLE, ME])
  }
  let k = 0
  const open = (from: object = base, extra: object = {}) => svc.postNairaPayouts(app, read({ ...BANK, idempotencyKey: `payout-key-${++k}`, from, ...extra }), res) as Promise<any>
  const row = async (id: string) => (await ctx.db.query('select * from cashout_orders where id = $1', [id])).rows[0]
  const swap = async (o: any) => (await ctx.db.query('select * from bridge_in_orders where id = $1', [o.bridge_in_id])).rows[0]
  const land = (got: string, dest: string) => Object.assign(world, { status: 'SUCCESS', got, dest })
  /** Books: every account's balance over both orders. */
  const books = async (id: string) => {
    const o = await row(id)
    const t: Record<string, bigint> = {}
    for (const j of [...deriveBridgeIn(await swap(o)), ...deriveCashout(o)]) for (const p of j.postings) if (p.currency === 'USDC') t[p.account] = (t[p.account] ?? 0n) + p.units
    return t
  }

  beforeAll(async () => {
    ctx = await testCtx({ STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test', STELLAR_BRIDGE_FEE_BPS: '30', CROSS_CHAIN_FLAT_FEE_USDC: '0.05', LINQ_ENABLED: '1', LINQ_API_KEY: 'k', LINQ_API_URL: 'http://linq.test', LINQ_BANKS_URL: 'http://linq.test/banks', STELLAR_DEPOSIT_SECRET: Keypair.random().secret() }, { fetch: fakeFetch })
    svc = new ConnectService(ctx)
    wallet = new CashoutService(ctx)
    await clear()
    await ctx.db.query(`insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret, webhook_url, settlement_address) values ($1, 'GOWNER', 'Shop', '{}', $2, 'klyro_test_y', 'whsec_y', 'https://shop.test/hook', $3) on conflict (id) do update set settlement_address = $3`, [APP, 'h' + Math.random(), SETTLE])
  })
  afterAll(async () => {
    if (!ctx) return
    await clear()
    await ctx.db.query('delete from dev_apps where id = $1', [APP]).catch(() => {})
    await closeCtx(ctx)
  })
  beforeEach(async () => {
    world = fresh()
    Object.assign(sent, { list: [], error: null })
    await clear()
    for (const key of await ctx.redis.keys('rl:*')) await ctx.redis.del(key)
  })

  it('prices naira so that the amount and the fee are exactly what arrived', () => {
    for (const u of [10_000_000n, 199_123_457n, 3_333_333_333n]) {
      const p = priceNaira(ctx, u, 1523.77, 0.02)!
      expect(p.usdc + p.fee).toBe(u)
      expect(p.usdc % 100_000n).toBe(0n)
      expect(Math.ceil((Number(p.ngn) / 1523.77) * 100)).toBeLessThanOrEqual(Number(p.usdc / 100_000n))
    }
    expect(priceNaira(ctx, 100_000n, 1500, 0.02)).toBeNull()
  })

  it('lists what it takes and refuses the rest by name', async () => {
    expect((await svc.getNairaPayoutNetworks()).items.map((c) => `${c.asset}@${c.chain}`)).toEqual(['USDC@stellar', 'XLM@stellar', 'MON@monad', 'USDC@base'])
    await expect(open({ ...base, chain: 'injective', asset: 'INJ' })).rejects.toMatchObject({ code: 'unsupported_asset', message: "Klyro can't cash out from injective. Supported chains: stellar, base, monad." })
    await expect(open({ ...base, asset: 'DOGE' })).rejects.toMatchObject({ code: 'unsupported_asset', message: "DOGE on base can't be cashed out. On base you can use USDC." })
    await expect(open({ ...base, refundTo: 'nope' })).rejects.toMatchObject({ code: 'bad_address' })
    await expect(open({ ...base, refundTo: undefined })).rejects.toThrow(/refundTo is needed/)
    await expect(open(base, { amountNgn: 5000 })).rejects.toThrow(/not both/)
    await expect(open(null as any)).rejects.toBeTruthy()
    await expect(open(base, { from: undefined })).rejects.toThrow(/either amountNgn/)
    expect(world.orders).toHaveLength(0)
  })

  it('refuses too little and too much before an address is given', async () => {
    Object.assign(world, { out: '1000000', min: '900000' })
    await expect(open()).rejects.toMatchObject({ code: 'below_minimum' })
    Object.assign(world, { out: '50000000000', min: '49000000000' })
    await expect(open()).rejects.toMatchObject({ code: 'payout_limit' })
    expect((await ctx.db.query('select 1 from bridge_in_orders where address = $1', [SETTLE])).rowCount).toBe(0)
  })

  it('swaps, prices at the rate of that moment, and pays the bank once', async () => {
    const { payout, deposit } = await open(base, { customerRef: 'ada' })
    expect(payout).toMatchObject({ status: 'awaiting_deposit', from: { chain: 'base', asset: 'USDC', amount: '20', refundTo: EVM }, refundTo: SETTLE })
    expect(deposit).toMatchObject({ chain: 'base', asset: 'USDC', amount: '20', memo: null })
    expect(world.quotes.at(-1)).toMatchObject({ recipient: PM.kp.publicKey(), refundTo: EVM })

    world.status = 'PROCESSING'
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    expect((await svc.getNairaPayoutsById(payout.id, app)).payout.status).toBe('converting')

    world.rate = 1600
    land('19.9000000', 'dest-ok')
    await bridgeInTick(ctx)
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    const o = await row(payout.id)
    expect(o.status).toBe('processing')
    // 19.9 less 0.3% and 0.05 is 19.7903; less 0.5%, in whole cents, 19.69 USDC at 1600.
    expect(o).toMatchObject({ amount_usdc: '19.69', amount_ngn: '31504', rate: '1600' })
    expect(sent.list).toEqual([{ to: LINQ_ACCOUNT, units: 196_900_000n }])
    expect(world.orders).toHaveLength(1)
    expect(world.orders[0]).toMatchObject({ bankAccount: '0123456789', amountNGN: 31504, customerRef: `${APP}:ada` })

    world.linq = 'disbursed'
    await cashoutTick(ctx)
    expect((await row(payout.id)).status).toBe('success')
    const b = await books(payout.id)
    expect(b['klyro:settlement'] ?? 0n).toBe(0n)
    expect(b['linq:offramp'] ?? 0n).toBe(0n)
    expect(b[`user:${SETTLE}`] ?? 0n).toBe(0n)
    // What the bank gave is Linq's plus Klyro's fees, to the last unit.
    expect(b['fx:linq'] + b['klyro:fees']).toBe(199_000_000n)
  })

  it('gives the USDC back, once, when the bank payout cannot open', async () => {
    const { payout } = await open()
    world.refuse = true
    land('19.9000000', 'dest-refused')
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    await cashoutTick(ctx)
    expect(await row(payout.id)).toMatchObject({ status: 'refunded', refund_amount: '19.7903' })
    expect(sent.list).toEqual([{ to: SETTLE, units: 197_903_000n }])
    const b = await books(payout.id)
    expect(b['klyro:settlement'] ?? 0n).toBe(0n)
    expect(b[`user:${SETTLE}`]).toBe(197_903_000n)
  })

  it('waits for a naira rate, then gives the USDC back if there is still none', async () => {
    const { payout } = await open()
    world.rate = null
    land('19.9000000', 'dest-norate')
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    expect((await row(payout.id)).status).toBe('awaiting_deposit')
    expect(sent.list).toEqual([])
    await ctx.db.query(`update bridge_in_orders set updated_at = now() - interval '31 minutes' where address = $1`, [SETTLE])
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    expect((await row(payout.id)).status).toBe('refunded')
    expect(sent.list).toEqual([{ to: SETTLE, units: 197_903_000n }])
  })

  it('follows a refunded swap: the coin went back, so nothing is paid', async () => {
    const { payout } = await open()
    world.status = 'REFUNDED'
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    expect((await svc.getNairaPayoutsById(payout.id, app)).payout).toMatchObject({ status: 'refunded', refund: null })
    expect(sent.list).toEqual([])
  })

  it('can be cancelled before the coin is sent; a coin sent after that comes back as USDC', async () => {
    const { payout } = await open()
    expect((await svc.postNairaPayoutsCancel(payout.id, app)).payout.status).toBe('expired')
    land('19.9000000', 'dest-cancelled')
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    expect((await row(payout.id)).status).toBe('refunded')
    expect(world.orders).toHaveLength(0)
    expect(sent.list).toEqual([{ to: SETTLE, units: 197_903_000n }])

    world = fresh()
    const second = await open()
    world.status = 'PROCESSING'
    await expect(svc.postNairaPayoutsCancel(second.payout.id, app)).rejects.toMatchObject({ code: 'not_cancellable' })
  })

  it('starts a payout that was priced but never sent (a crash in between)', async () => {
    const { payout } = await open()
    await ctx.db.query(`update cashout_orders set funded_at = now(), converting_at = now(), updated_at = now() - interval '1 minute', amount_usdc = '10', fee_usdc = '0.05', amount_ngn = '15000' where id = $1`, [payout.id])
    await cashoutTick(ctx)
    await cashoutTick(ctx)
    expect(sent.list).toEqual([{ to: LINQ_ACCOUNT, units: 100_000_000n }])
  })

  it('the same key returns the same payout and address', async () => {
    const ask = { ...BANK, idempotencyKey: 'payout-key-same', from: base }
    const a = (await svc.postNairaPayouts(app, read(ask), res)) as any
    const b = (await svc.postNairaPayouts(app, read(ask), res)) as any
    expect(b).toMatchObject({ replayed: true, payout: { id: a.payout.id }, deposit: a.deposit })
  })

  it('the key of a payout that expired unpaid is refused, by the body and by the header, and never hands out its address', async () => {
    const ask = { ...BANK, idempotencyKey: 'payout-key-dead', from: base }
    const a = (await svc.postNairaPayouts(app, read(ask), res)) as any
    await refuseExpiredAnswer(ctx.db, APP, '/v1/connect/naira/payouts', a) // still open: fine
    await ctx.db.query(`update cashout_orders set status = 'expired' where id = $1`, [a.payout.id])
    const no = { status: 409, code: 'payout_expired', extra: { payoutId: a.payout.id } }
    await expect(svc.postNairaPayouts(app, read(ask), res)).rejects.toMatchObject(no)
    await expect(refuseExpiredAnswer(ctx.db, APP, '/v1/connect/naira/payouts', a)).rejects.toMatchObject(no)
    // Another route, another app, or an answer with no payout in it is replayed as before.
    await refuseExpiredAnswer(ctx.db, APP, '/v1/connect/payouts/klyro', a)
    await refuseExpiredAnswer(ctx.db, 'app_other', '/v1/connect/naira/payouts', a)
    await refuseExpiredAnswer(ctx.db, APP, '/v1/connect/naira/payouts', null)
    // One that was paid and came back keeps answering: its story matters.
    await ctx.db.query(`update cashout_orders set status = 'refunded' where id = $1`, [a.payout.id])
    expect(await svc.postNairaPayouts(app, read(ask), res)).toMatchObject({ replayed: true })
  })

  it('takes XLM on Stellar with a memo, and USDC there with no swap at all', async () => {
    const xlm = await open({ chain: 'stellar', asset: 'XLM', amount: '100', refundTo: PAYER })
    expect(world.quotes.at(-1)).toMatchObject({ depositMode: 'MEMO', originAsset: 'st-xlm' })
    expect(xlm.deposit.memo).toBeTruthy()
    const before = world.quotes.length
    const usdc = await open({ chain: 'stellar', asset: 'USDC', amount: '20' })
    expect(world.quotes).toHaveLength(before)
    expect(usdc.payout.from).toBeNull()
    expect(Number(usdc.deposit.amount)).toBeLessThanOrEqual(20)
    expect(Number(usdc.deposit.amount)).toBeGreaterThan(19.97)
    // The original way still works.
    const ngn = (await svc.postNairaPayouts(app, read({ ...BANK, amountNgn: 15000, idempotencyKey: 'payout-key-ngn' }), res)) as any
    expect(ngn).toMatchObject({ payout: { amountNgn: '15000', amountUsdc: '10' }, deposit: { amount: '10.05' } })
  })

  it('quotes without opening anything', async () => {
    const { quote } = await svc.postNairaPayoutQuote(app, read({ from: base }))
    expect(quote).toMatchObject({ rate: '1500', expectedNgn: '29685', amountUsdc: '19.79' })
    expect(Number(quote.minNgn)).toBeLessThan(Number(quote.expectedNgn))
    expect(world.quotes.every((q) => q.dry)).toBe(true)
    expect((await ctx.db.query('select 1 from cashout_orders where app_id = $1', [APP])).rowCount).toBe(0)
  })

  it('works from the wallet: history shows it once the coin moves, and a failure lands in the balance', async () => {
    const { order } = (await wallet.postAccountsByAddressCashoutAny(ME, read({ ...BANK, from: base }))) as any
    expect((await wallet.getAccountsByAddressCashout(ME)).items).toHaveLength(0)
    world.status = 'PROCESSING'
    await bridgeInTick(ctx)
    await cashoutTick(ctx)
    expect((await wallet.getAccountsByAddressCashout(ME)).items).toMatchObject([{ id: order.id, status: 'converting' }])
    world.refuse = true
    land('19.9000000', 'dest-wallet')
    await bridgeInTick(ctx)
    expect(await row(order.id)).toMatchObject({ status: 'refunded' })
    expect(sent.list).toEqual([{ to: ME, units: 197_903_000n }])
  })
})
