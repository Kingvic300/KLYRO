/** Receiving BTC and USDT into a Klyro account: credited once, only what Stellar shows arrived. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const PM = vi.hoisted(() => ({ kp: null as unknown as { publicKey(): string } }))
const BAD = vi.hoisted(() => ({ a: '' }))
vi.mock('../../src/service/stellar/memo-required', () => ({ memoRequired: async (_c: unknown, _n: unknown, a: string[]) => (a[0] === MEMO.a ? { [a[0]]: 'Binance' } : {}) }))
const MEMO = vi.hoisted(() => ({ a: '' }))
const sent = vi.hoisted(() => ({ list: [] as { to: string; units: bigint }[], error: null as Error | null }))
vi.mock('../../src/service/stellar/net', async (orig) => {
  const { Keypair } = await import('@stellar/stellar-sdk')
  PM.kp = Keypair.random()
  return { ...(await orig<object>()), stellarNet: () => ({ name: 'testnet', xlmSac: 'CXLM', usdcSac: 'CUSDC', usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', get denylist() { return new Set([BAD.a]) }, paymaster: PM.kp }) }
})
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  paymasterTransfer: async (_n: unknown, _sac: string, to: string, units: bigint) => {
    if (sent.error) throw sent.error
    sent.list.push({ to, units })
    return { hash: `credit${sent.list.length}` }
  },
}))

const { bridgeInTick, btcDepositSent, depositSent, previewIn, quoteIn, sources } = await import('../../src/service/stellar/bridge-in')
const { arrivesFor, paidFromAbroad } = await import('../../src/service/stellar/arrives')
const { paymentsTick } = await import('../../src/service/payments/payments')

const ME = Keypair.random().publicKey()
const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const BRIDGE = 'CCLWL5NYSV2WJQ3VBU44AMDHEVKEPA45N2QP2LL62O3JVKPGWWAQUVAG'
const TOKENS = [
  { assetId: 'nep141:btc.omft.near', blockchain: 'btc', symbol: 'BTC', decimals: 8 },
  { assetId: 'nep141:aptos-btc', blockchain: 'aptos', symbol: 'BTC', decimals: 8 },
  { assetId: 'nep141:tron-usdt', blockchain: 'tron', symbol: 'USDT', decimals: 6 },
  { assetId: 'nep245:monad-mon', blockchain: 'monad', symbol: 'MON', decimals: 18 },
  { assetId: 'nep245:bsc-mon', blockchain: 'bsc', symbol: 'MON', decimals: 18 },
  { assetId: 'nep141:base-eth', blockchain: 'base', symbol: 'ETH', decimals: 18 },
  { assetId: 'nep141:sol-eth', blockchain: 'sol', symbol: 'ETH', decimals: 8 },
  { assetId: 'nep245:stellar-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7 },
  { assetId: 'nep141:stellar-xlm', blockchain: 'stellar', symbol: 'XLM', decimals: 7 },
  { assetId: 'nep141:arb-usdt0', blockchain: 'arb', symbol: 'USDT0', decimals: 6, contractAddress: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9' },
  { assetId: 'nep245:op-usdt', blockchain: 'op', symbol: 'USDT', decimals: 6, contractAddress: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58' },
  { assetId: 'nep245:op-usdt0', blockchain: 'op', symbol: 'USDT0', decimals: 6, contractAddress: '0x01bff41798a0bcf287b996046ca68b395dbc1071' },
]

/** 1Click and Horizon, as the order sees them. */
const world = { status: 'PENDING_DEPOSIT', destTx: null as string | null, credited: [] as { account: string; amount: string; code: string; issuer: string }[], quotes: [] as any[], landed: [] as { hash: string; amount: string; from?: string }[], paidTo: null as string[] | null, submits: [] as any[], holds: true as boolean | null }
const fakeFetch = (async (url: string, init?: RequestInit) => {
  const u = String(url)
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  if (u.endsWith('/v0/tokens')) return json(TOKENS)
  if (u.endsWith('/v0/quote')) {
    world.quotes.push(JSON.parse(String(init!.body)))
    return json({ quote: { amountIn: '300000', amountOut: '1495656374', minAmountOut: '1480699810', depositAddress: `bc1qdeposit${world.quotes.length}`, timeEstimate: 820 } })
  }
  if (u.endsWith('/v0/deposit/submit')) return world.submits.push(JSON.parse(String(init!.body))), json({})
  if (u.includes('/payments')) return json({ _embedded: { records: world.landed.map((l) => ({ transaction_hash: l.hash, transaction_successful: true, created_at: new Date(Date.now() + 5_000).toISOString(), asset_balance_changes: [{ from: l.from ?? BRIDGE, to: PM.kp.publicKey(), amount: l.amount, asset_code: 'USDC', asset_issuer: ISSUER }] })) } })
  if (u.includes('/v0/status') && world.paidTo && !world.paidTo.some((a) => u.includes(a))) return json({ status: 'PENDING_DEPOSIT' })
  if (u.includes('/v0/status')) return json({ status: world.status, swapDetails: { originChainTxHashes: world.status === 'PENDING_DEPOSIT' ? [] : [{ hash: 'btctx' }], destinationChainTxHashes: world.destTx ? [{ hash: world.destTx }] : [] } })
  if (/\/accounts\/G[A-Z2-7]{55}$/.test(u)) return world.holds === null ? json({}, 404) : json({ balances: world.holds ? [{ asset_code: 'USDC', asset_issuer: ISSUER }] : [{}] })
  if (u.includes('/effects')) return json({ _embedded: { records: world.credited.map((c) => ({ type: 'account_credited', account: c.account, amount: c.amount, asset_code: c.code, asset_issuer: c.issuer })) } })
  return json({ message: 'not found' }, 404)
}) as typeof fetch

describe('receiving from other chains', () => {
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx({ STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test', STELLAR_BRIDGE_FEE_BPS: '30' }, { fetch: fakeFetch })
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(world, { status: 'PENDING_DEPOSIT', destTx: null, credited: [], quotes: [], landed: [], paidTo: null, submits: [], holds: true })
    await ctx.redis.del('bridge-in:early')
    Object.assign(sent, { list: [], error: null })
    await ctx.db.query('delete from bridge_in_orders')
    await ctx.redis.del(`rl:bridge:in:${ME}`).catch(() => {})
  })
  const row = async (id: string) => (await ctx.db.query('select * from bridge_in_orders where id = $1', [id])).rows[0]
  const btc = () => quoteIn(ctx, ME, { sourceAsset: 'nep141:btc.omft.near', amount: '0.003', refundTo: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' })

  it('offers native BTC, ETH, MON and USDT, never wrapped copies', async () => {
    const s = await sources(ctx)
    expect(s.map((x) => `${x.symbol}@${x.chain}`)).toEqual(['BTC@btc', 'ETH@base', 'MON@monad', 'USDT@arb', 'USDT@op', 'USDT@tron'])
    // Arbitrum's USD₮0 is its USDT. Optimism has two: the one listed as USDT stays, and says which contract it is.
    expect(s.find((x) => x.chain === 'arb')).toMatchObject({ assetId: 'nep141:arb-usdt0', token: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9' })
    expect(s.find((x) => x.chain === 'op')).toMatchObject({ assetId: 'nep245:op-usdt', token: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58' })
  })

  it('quotes to the paymaster with the sender as refund address; refuses a bad refund address', async () => {
    await expect(quoteIn(ctx, ME, { sourceAsset: 'nep141:btc.omft.near', amount: '0.003', refundTo: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlp' })).rejects.toThrow(/refund address/)
    const q = await btc()
    expect(world.quotes[0]).toMatchObject({ recipient: PM.kp.publicKey(), refundTo: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', amount: '300000', destinationAsset: 'nep245:stellar-usdc' })
    expect(q.order).toMatchObject({ amount: '0.003', deposit: { address: 'bc1qdeposit1' }, expectedUsdc: '149.5656374', status: 'awaiting_deposit' })
  })

  it("says the bridge's minimum in the coin, not in raw units", async () => {
    const real = ctx.fetch
    ctx.fetch = (async (url: string, init?: RequestInit) =>
      String(url).endsWith('/v0/quote') ? new Response(JSON.stringify({ message: 'Amount is too low for bridge, try at least 8300' }), { status: 400 }) : real(url, init)) as typeof fetch
    try {
      await expect(btc()).rejects.toThrow("That is below the bridge's minimum. Send at least 0.000083 BTC.")
    } finally {
      ctx.fetch = real
    }
  })

  it('with no amount, quotes FLEX_INPUT at the minimum and takes any deposit above it', async () => {
    const real = ctx.fetch
    let calls = 0
    ctx.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/v0/quote') && calls++ === 0) return new Response(JSON.stringify({ message: 'Amount is too low for bridge, try at least 8300' }), { status: 400 })
      return real(url, init)
    }) as typeof fetch
    try {
      const { order } = await quoteIn(ctx, ME, { sourceAsset: 'nep141:btc.omft.near', refundTo: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' })
      expect(world.quotes.at(-1)).toMatchObject({ swapType: 'FLEX_INPUT', amount: '8300' })
      expect(order).toMatchObject({ flexible: true, amount: '0.000083' })
    } finally {
      ctx.fetch = real
    }
  })

  it('credits only what Stellar shows arrived, minus the fee, once', async () => {
    const { order } = await btc()
    world.status = 'PROCESSING'
    await bridgeInTick(ctx)
    expect((await row(order.id)).status).toBe('processing')

    // 1Click says success, but the USDC is not on Stellar yet: nothing is credited.
    world.status = 'SUCCESS'
    world.destTx = 'stellardelivery'
    await bridgeInTick(ctx)
    expect(sent.list).toHaveLength(0)

    // Arrived: 149 USDC to the paymaster (less than quoted), plus noise that must be ignored.
    world.credited = [
      { account: PM.kp.publicKey(), amount: '149.0000000', code: 'USDC', issuer: ISSUER },
      { account: PM.kp.publicKey(), amount: '5.0000000', code: 'USDC', issuer: 'GFAKEISSUER' },
      { account: ME, amount: '9.0000000', code: 'USDC', issuer: ISSUER },
    ]
    await bridgeInTick(ctx)
    await bridgeInTick(ctx)
    expect(sent.list).toEqual([{ to: ME, units: 1_490_000_000n - 4_470_000n - 900_000n }]) // 0.30% + flat 0.09 USDC
    expect(await row(order.id)).toMatchObject({ status: 'credited', received_units: '1490000000', fee_units: '5370000', credit_tx: 'credit1' })

    await paymentsTick(ctx)
    const p = (await ctx.db.query(`select status, kind from payment_intents where source = 'bridge_in' and source_id = $1`, [order.id])).rows[0]
    expect(p).toEqual({ status: 'completed', kind: 'receive_crypto' })
  })

  it('one delivery can never credit two orders', async () => {
    const a = await btc()
    const b = await btc()
    world.status = 'SUCCESS'
    world.destTx = 'samedelivery'
    world.credited = [{ account: PM.kp.publicKey(), amount: '10.0000000', code: 'USDC', issuer: ISSUER }]
    await bridgeInTick(ctx)
    expect(sent.list).toHaveLength(1)
    const statuses = [(await row(a.order.id)).status, (await row(b.order.id)).status].sort()
    expect(statuses).toEqual(['credited', 'requires_attention'])
  })

  it('a credit with an unknown outcome is never retried; one that surely failed is', async () => {
    const { order } = await btc()
    world.status = 'SUCCESS'
    world.destTx = 'd1'
    world.credited = [{ account: PM.kp.publicKey(), amount: '10.0000000', code: 'USDC', issuer: ISSUER }]
    sent.error = new Error('send failed: TRY_AGAIN_LATER')
    await bridgeInTick(ctx)
    expect(await row(order.id)).toMatchObject({ status: 'received', credit_tx: null })
    sent.error = new Error('fetch failed')
    await bridgeInTick(ctx)
    expect((await row(order.id)).status).toBe('requires_attention')
    sent.error = null
    await bridgeInTick(ctx)
    expect(sent.list).toHaveLength(0)
  })

  it('a refund by the bridge goes to the sender; Klyro credits nothing', async () => {
    const { order } = await btc()
    world.status = 'REFUNDED'
    await bridgeInTick(ctx)
    const o = await row(order.id)
    expect(o.status).toBe('refunded')
    expect(o.error).toMatch(/bc1qxy2k/)
    expect(sent.list).toHaveLength(0)
  })

  describe('before 1Click says it is done', () => {
    const arrive = (hash: string, amount = '149.0000000', from?: string) => {
      world.landed.push({ hash, amount, from })
      world.credited = [{ account: PM.kp.publicKey(), amount, code: 'USDC', issuer: ISSUER }]
    }
    beforeEach(async () => {
      world.status = 'PROCESSING'
      // Rows other test files leave behind would, rightly, stop an early credit.
      await ctx.db.query('delete from wallet_moves')
      await ctx.db.query('delete from treasury_moves')
    })

    it('credits a payment from the bridge that fits only this order, once', async () => {
      const { order } = await btc()
      await bridgeInTick(ctx)
      expect((await row(order.id)).status).toBe('processing')
      arrive('early1')
      await bridgeInTick(ctx)
      expect(await row(order.id)).toMatchObject({ status: 'credited', dest_tx: 'early1' })
      // 1Click then names the same delivery: nothing more is paid, and the check is closed.
      Object.assign(world, { status: 'SUCCESS', destTx: 'early1' })
      await bridgeInTick(ctx)
      expect(sent.list).toHaveLength(1)
      expect(await ctx.redis.hlen('bridge-in:early')).toBe(0)
    })

    it('waits when another paid order could own it, but not for one nobody paid', async () => {
      const a = await btc()
      const b = await btc()
      arrive('early2')
      await bridgeInTick(ctx)
      expect(sent.list).toHaveLength(0)
      world.paidTo = [(await row(a.order.id)).deposit_address]
      await bridgeInTick(ctx)
      expect((await row(a.order.id)).status).toBe('credited')
      expect((await row(b.order.id)).status).not.toBe('credited')
    })

    it('waits when two payments fit, the amount is off, or it is not from the bridge', async () => {
      await btc()
      arrive('x1')
      arrive('x2')
      await bridgeInTick(ctx)
      world.landed = []
      arrive('x3', '120.0000000')
      await bridgeInTick(ctx)
      world.landed = []
      arrive('x4', '149.0000000', 'CSOMEONEELSE')
      await bridgeInTick(ctx)
      expect(sent.list).toHaveLength(0)
    })

    it.each([
      ['a refund of a treasury move', 'treasury_moves', `insert into treasury_moves (id, kind, from_chain, to_chain, asset, usd, amount_in, status) values ('t_early', 'bridge', 'stellar', 'base', 'usdc', 149, '1', 'failed')`],
      ['a treasury move into Stellar', 'treasury_moves', `insert into treasury_moves (id, kind, from_chain, to_chain, asset, usd, amount_in, status) values ('t_early', 'bridge', 'base', 'stellar', 'usdc', 149, '1', 'done')`],
      ['a move from Starknet', 'wallet_moves', `insert into wallet_moves (id, wallet, from_network, to_network, asset, amount_in, amount_out, min_amount_out, pay_to, deposit_address, recipient, deadline) values ('t_early', 'w', 'starknet', 'stellar', 'USDC', '149', '149', '148', 'p', 'd', 'r', now())`],
    ])('waits when it could be %s', async (_what, table, insert) => {
      await btc()
      arrive('x5')
      await ctx.db.query(insert)
      try {
        await bridgeInTick(ctx)
        expect(sent.list).toHaveLength(0)
      } finally {
        await ctx.db.query(`delete from ${table} where id = 't_early'`)
      }
    })

    it('reports an order paid from a delivery 1Click does not name', async () => {
      await btc()
      arrive('early3')
      const error = vi.spyOn(ctx.log, 'error')
      await bridgeInTick(ctx)
      Object.assign(world, { status: 'SUCCESS', destTx: 'another' })
      await bridgeInTick(ctx)
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ paidFrom: 'early3', named: ['another'] }), expect.stringMatching(/check it by hand/))
      error.mockRestore()
    })
  })

  it('tells 1Click about a deposit made from the wallet, and moves the order on', async () => {
    const { order } = await btc()
    await depositSent(ctx, { to: order.deposit.address, symbol: 'ETH', amount: '0.003', hash: '0xno' })
    expect(world.submits).toEqual([])
    await depositSent(ctx, { to: order.deposit.address.toUpperCase(), symbol: 'BTC', amount: '0.003', hash: '0xabc' })
    expect(world.submits).toEqual([{ txHash: '0xabc', depositAddress: order.deposit.address }])
    expect(await row(order.id)).toMatchObject({ status: 'deposited', origin_tx: '0xabc' })
  })

  it("tells 1Click about a Bitcoin payment, only for the wallet's own order", async () => {
    const { order } = await btc()
    await btcDepositSent(ctx, 'GSOMEONEELSE', order.id, 'tx1')
    expect(world.submits).toEqual([])
    await btcDepositSent(ctx, ME, order.id, 'tx1')
    expect(world.submits).toEqual([{ txHash: 'tx1', depositAddress: order.deposit.address }])
    // Not confirmed yet: the order waits for 1Click to see it.
    expect((await row(order.id)).status).toBe('awaiting_deposit')
  })

  describe("paying someone else's Stellar address", () => {
    const THEM = Keypair.random().publicKey()
    const pay = (to = THEM, amount = '0.003') => quoteIn(ctx, ME, { sourceAsset: 'nep141:btc.omft.near', amount, refundTo: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', payTo: to })
    const deliver = () => Object.assign(world, { status: 'SUCCESS', destTx: 'theirs', credited: [{ account: PM.kp.publicKey(), amount: '149.0000000', code: 'USDC', issuer: ISSUER }] })

    it('pays them, once, minus the fee shown before signing', async () => {
      const q = await pay()
      expect(q).toMatchObject({ firstTime: true, order: { payTo: THEM, paidBack: false } })
      expect(Number(q.order.netUsdc)).toBeLessThan(Number(q.order.expectedUsdc))
      deliver()
      await bridgeInTick(ctx)
      await bridgeInTick(ctx)
      const o = await row(q.order.id)
      expect(sent.list).toEqual([{ to: THEM, units: 1_490_000_000n - BigInt(o.fee_units) }])
      expect(o).toMatchObject({ status: 'credited', paid_back: false })
      const net = String(Number(sent.list[0].units) / 1e7)
      expect(await paidFromAbroad(ctx, o.credit_tx)).toMatchObject({ from: ME, payments: [{ asset: 'USDC', delta: `-${net}`, counterparty: THEM }], paidWith: { amount: '0.003', asset: 'BTC', network: 'Bitcoin' } })
    })

    it('shows the price while typing, without opening an address', async () => {
      const { price } = await previewIn(ctx, ME, { sourceAsset: 'nep141:btc.omft.near', amount: '0.003', refundTo: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', payTo: THEM })
      expect(world.quotes[0]).toMatchObject({ dry: true })
      expect((await ctx.db.query('select 1 from bridge_in_orders')).rowCount).toBe(0)
      expect(price.netUsdc).toBe((await pay()).order.netUsdc)
    })

    it('tells a receipt what arrives on the other network, and no address', async () => {
      const hash = 'ab'.repeat(32)
      await ctx.db.query(`insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline, status, deposit_tx) values ('brg_rcpt', $1, 'testnet', 'USDC', '10', 'x', 'monad', 'MON', '0xsecret', 'd', '', 'd', '1122400000000000000000', '1', 18, now(), 'success', $2)`, [ME, hash])
      const a = await arrivesFor(ctx, hash)
      expect(a).toEqual({ amount: '1122.4', asset: 'MON', network: 'Monad', exact: false, state: 'arrived' })
      expect(await arrivesFor(ctx, 'cd'.repeat(32))).toBeNull()
      await ctx.db.query(`delete from bridge_orders where id = 'brg_rcpt'`)
    })

    it('gives it to the sender when they can no longer take USDC, and only then', async () => {
      const { order } = await pay()
      deliver()
      sent.error = new Error('simulation: trustline missing')
      await bridgeInTick(ctx)
      expect(await row(order.id)).toMatchObject({ status: 'received', paid_back: false }) // they still can: a passing fault
      world.holds = false
      await bridgeInTick(ctx)
      expect(await row(order.id)).toMatchObject({ status: 'received', paid_back: true })
      sent.error = null
      await bridgeInTick(ctx)
      expect(sent.list.map((x) => x.to)).toEqual([ME])
    })

    it('refuses who cannot be paid before giving any address', async () => {
      BAD.a = Keypair.random().publicKey()
      MEMO.a = Keypair.random().publicKey()
      await expect(pay('GNOTANADDRESS')).rejects.toThrow(/valid Stellar address/)
      await expect(pay(ME)).rejects.toThrow(/your own/)
      await expect(pay(PM.kp.publicKey())).rejects.toThrow(/lost/)
      await expect(pay(BAD.a)).rejects.toThrow(/steal/)
      await expect(pay(MEMO.a)).rejects.toThrow(/Binance needs a memo/)
      world.holds = false
      await expect(pay()).rejects.toThrow(/can't take USDC/)
      world.holds = null
      await expect(pay()).rejects.toThrow(/does not exist/)
      expect(world.quotes).toEqual([])
    })
  })
})
