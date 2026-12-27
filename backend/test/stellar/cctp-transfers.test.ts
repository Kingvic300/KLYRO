/** Cross-chain USDC (Stellar → Base by CCTP, through Klyro): routes, burn once, mint once, never complete early. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const chain = vi.hoisted(() => ({
  burns: [] as { units: bigint; to: string; domain: number }[],
  burnError: null as Error | null,
  refunds: [] as { to: string; units: bigint }[],
  attested: null as null | { message: string; attestation: string; parsed: Record<string, unknown> },
  used: new Set<string>(),
  receives: 0,
  receiveError: null as Error | null,
  gasWei: 10n ** 18n,
  minted: [] as string[],
  home: 0,
  sends: [] as string[],
  fate: 'sent' as 'sent' | 'dead' | 'unknown',
  sendError: null as Error | null,
  quote: 1_000n * 10n ** 18n,
}))
const RELAYER = '0x3333333333333333333333333333333333333333'
const PM = vi.hoisted(() => ({ kp: null as unknown }))

vi.mock('../../src/service/stellar/net', async (orig) => {
  const { Keypair } = await import('@stellar/stellar-sdk')
  PM.kp = Keypair.random()
  return { ...(await orig<object>()), stellarNet: () => ({ name: 'testnet', xlmSac: 'CXLM', usdcSac: 'CUSDC', paymaster: PM.kp }) }
})
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  paymasterTransfer: async (_n: unknown, _sac: string, to: string, units: bigint) => (chain.refunds.push({ to, units }), { hash: `refund${chain.refunds.length}` }),
}))
vi.mock('../../src/service/cctp/cctp', async (orig) => ({
  ...(await orig<object>()),
  burnFromStellar: async (_n: unknown, units: bigint, to: string, domain: number) => {
    if (chain.burnError) throw chain.burnError
    chain.burns.push({ units, to, domain })
    return { hash: `burn${chain.burns.length}` }
  },
  attestation: async () => chain.attested,
  mintAndForward: async () => (chain.home++, { hash: `home${chain.home}` }),
}))
vi.mock('../../src/gateway/kyber', async (orig) => ({
  ...(await orig<object>()),
  kyberOn: () => true,
  fairRoute: async () => ({ out: chain.quote, gas: 500_000n, summary: {} }),
  kyberQuote: async () => ({ out: chain.quote, gas: 500_000n, summary: {} }),
  kyberCallFor: async (_c: unknown, _id: number, r: { out: bigint }, units: bigint, p: { to: string; least: bigint }) => (r.out < p.least ? null : `swap:${units}:${p.to}`),
}))
vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async (_ctx: unknown, id: string) => ({ ethereum: 2000, 'polygon-ecosystem-token': 0.25 })[id] ?? null }))
vi.mock('../../src/gateway/base', async (orig) => ({
  ...(await orig<object>()),
  evmWallet: (_ctx: unknown, id: string) => ({
    address: RELAYER,
    contracts: { tokenMessenger: '0x4444444444444444444444444444444444444444', chain: { id: 8453 } },
    allow: async () => {},
    burnCall: (p: { units: bigint }) => ({ to: '0x4444444444444444444444444444444444444444', data: `back:${p.units}` }),
    sendSaved: async (call: { data: string }, save: (p: object) => Promise<void>) => {
      if (chain.sendError) throw chain.sendError
      await save({ hash: `0x${String(chain.sends.length + 1).padStart(64, '0')}`, raw: '0x', nonce: chain.sends.length, at: Date.now() })
      chain.sends.push(call.data)
    },
    fateOf: async () => ({ state: chain.fate, paidOut: chain.fate === 'sent' ? 1_001n * 10n ** 18n : undefined }),
    gasPrice: async () => 1_000_000_000n, // 1 gwei
    ethBalance: async () => chain.gasWei,
    nonceUsed: async (n: string) => chain.used.has(n),
    receive: async (_m: string) => {
      if (chain.receiveError) throw chain.receiveError
      chain.receives++
      chain.minted.push(id)
      chain.used.add('0xnonce')
      return `0x${'ab'.repeat(32)}`
    },
  }),
}))

const { cctpFee, cctpTick, createTransfer, fundCctp, publicTransfer, routes, swapQuote } = await import('../../src/service/cctp/transfers')
const { evmBytes32, contractBytes32, forwarderHook, STELLAR_CCTP } = await import('../../src/service/cctp/cctp')
const { paymentsTick, getPayment } = await import('../../src/service/payments/payments')
const { ledgerTick, trail } = await import('../../src/service/ledger/ledger')

const ME = Keypair.random().publicKey()
const TO = '0x1111111111111111111111111111111111111111'

describe('cross-chain transfers', () => {
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx({ CCTP_ENABLED: '1', CCTP_FEE_BPS: '10', CCTP_CHAINS: 'base,polygon' })
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(chain, { burns: [], burnError: null, refunds: [], attested: null, used: new Set(), receives: 0, receiveError: null, gasWei: 10n ** 18n, minted: [] })
    await ctx.db.query('delete from cctp_transfers where address = $1', [ME])
    await ctx.redis.del(`rl:xc:new:${ME}`).catch(() => {})
  })
  const pay = async (requestId: string) => {
    await ctx.db.query(`update payment_requests set status = 'paid', paid_tx = 'userpay', paid_by = $2 where id = $1`, [requestId, ME])
    return fundCctp(ctx, requestId, ME)
  }
  const attest = (amountUnits: bigint, recipient = TO, domain = 6) => {
    chain.attested = { message: '0xmsg', attestation: '0xatt', parsed: { destinationDomain: domain, mintRecipient: evmBytes32(recipient as `0x${string}`), amount: amountUnits, feeExecuted: 0n, nonce: '0xnonce' } }
  }
  const row = async (id: string) => (await ctx.db.query('select * from cctp_transfers where id = $1', [id])).rows[0]

  it('lists routes honestly: CCTP to Base is native USDC; the 1Click bridge is not', () => {
    const r = routes(ctx)
    expect(r.find((x) => x.protocol === 'cctp' && x.to === 'base')).toMatchObject({ available: true, nativeUsdc: true, etaSecs: null })
    expect(r.find((x) => x.to === 'stellar')).toMatchObject({ available: false })
    expect(r.find((x) => x.protocol === 'cctp' && x.to === 'ethereum')).toMatchObject({ available: false, reason: expect.stringMatching(/not switched on/) })
    expect(r.filter((x) => x.protocol === 'cctp' && x.from === 'stellar').map((x) => x.to)).toEqual(['ethereum', 'avalanche', 'optimism', 'arbitrum', 'base', 'polygon', 'unichain', 'linea', 'sonic', 'monad', 'injective'])
    expect(r.filter((x) => x.protocol === 'near_intents').every((x) => !x.nativeUsdc)).toBe(true)
  })

  it('refuses what CCTP cannot carry before anything is signed', async () => {
    await expect(createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '1.2345678' })).rejects.toThrow(/6 decimals/)
    await expect(createTransfer(ctx, ME, { to: 'base', recipient: 'GABC', amount: '5' })).rejects.toThrow(/not a Base address/)
    await expect(createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '0.5' })).rejects.toThrow(/between/)
    await expect(createTransfer(ctx, ME, { to: 'solana', recipient: TO, amount: '5' })).rejects.toMatchObject({ code: 'route_unsupported' })
    await expect(createTransfer(ctx, ME, { to: 'ethereum', recipient: TO, amount: '5' })).rejects.toMatchObject({ code: 'route_unavailable' })
    expect(cctpFee(ctx, '25')).toBe('0.025')
    expect(cctpFee(ctx, '1.000001')).toBe('0.001001') // rounded up, whole 6-decimal units
  })

  it('pays, burns once, waits for Circle, mints once on Base, then completes', async () => {
    const t = await createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '25' })
    // 0.10% fee (0.025) + Base gas: 250k gas at 1 gwei = 0.00025 ETH = $0.50 + Klyro's flat 0.09.
    expect(t.action).toMatchObject({ type: 'transfer', asset: 'USDC', amount: '25.615' })
    expect(t.transfer).toMatchObject({ fee: '0.615', networkFee: '0.5' })
    const f = await pay(t.requestId)
    expect(f?.status).toBe('burned')
    expect(chain.burns).toEqual([{ units: 250_000_000n, to: TO, domain: 6 }])
    expect(await fundCctp(ctx, t.requestId, ME)).toBeNull() // a second notice never burns again

    await cctpTick(ctx) // Circle has not attested yet
    expect((await row(t.transfer.id)).status).toBe('burned')

    attest(25_000_000n)
    chain.receiveError = new Error('Base RPC down')
    await cctpTick(ctx)
    expect((await row(t.transfer.id)).status).toBe('attested') // not completed: nothing minted yet
    chain.receiveError = null
    await cctpTick(ctx)
    await cctpTick(ctx)
    expect(chain.receives).toBe(1)
    const done = await row(t.transfer.id)
    expect(done).toMatchObject({ status: 'completed', minted_units: '25000000' })

    await paymentsTick(ctx)
    const p = (await ctx.db.query(`select id from payment_intents where source = 'cctp' and source_id = $1`, [t.transfer.id])).rows[0]
    const full = (await getPayment(ctx, { address: ME }, p.id))!
    expect(full.history.map((h) => h.to)).toContain('completed')
    expect(full.legs.map((l) => [l.step, l.status])).toEqual([
      ['payment', 'confirmed'],
      ['burn', 'confirmed'],
      ['attestation', 'confirmed'],
      ['mint', 'confirmed'],
    ])

    await ledgerTick(ctx)
    const books = await trail(ctx, 'cctp', t.transfer.id)
    expect(books.map((j) => j.step)).toEqual(['paid', 'fee', 'burned', 'minted'])
  })

  it('never mints a message that does not match the transfer', async () => {
    const t = await createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10' })
    await pay(t.requestId)
    attest(10_000_000n, '0x2222222222222222222222222222222222222222')
    await cctpTick(ctx)
    expect(chain.receives).toBe(0)
    expect((await row(t.transfer.id)).status).toBe('requires_attention')
  })

  it('a message someone else relayed counts as minted', async () => {
    const t = await createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10' })
    await pay(t.requestId)
    attest(10_000_000n)
    chain.used.add('0xnonce')
    await cctpTick(ctx)
    expect(chain.receives).toBe(0)
    expect((await row(t.transfer.id)).status).toBe('completed')
  })

  it('a burn that surely failed is refunded in full; an unknown outcome is never refunded or retried', async () => {
    const a = await createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10' })
    chain.burnError = new Error('deposit_for_burn simulation failed: HostError')
    expect((await pay(a.requestId))?.status).toBe('failed')
    expect(chain.refunds).toEqual([{ to: ME, units: 106_000_000n }])
    expect((await row(a.transfer.id)).status).toBe('refunded')

    const b = await createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10' })
    chain.burnError = new Error('fetch failed')
    expect((await pay(b.requestId))?.status).toBe('requires_attention')
    expect(chain.refunds).toHaveLength(1)
    chain.burnError = null
    await cctpTick(ctx)
    expect(chain.burns).toHaveLength(0)
  })

  it('unpaid transfers expire', async () => {
    const t = await createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10' })
    await ctx.db.query(`update cctp_transfers set deadline = now() - interval '1 minute' where id = $1`, [t.transfer.id])
    await cctpTick(ctx)
    expect((await row(t.transfer.id)).status).toBe('expired')
  })
})

describe('more CCTP chains', () => {
  const attest = (amountUnits: bigint, recipient: string, domain: number) => {
    chain.attested = { message: '0xmsg', attestation: '0xatt', parsed: { destinationDomain: domain, mintRecipient: evmBytes32(recipient as `0x${string}`), amount: amountUnits, feeExecuted: 0n, nonce: '0xnonce' } }
  }
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx({ CCTP_ENABLED: '1', CCTP_FEE_BPS: '10', CCTP_CHAINS: 'base,polygon' })
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(chain, { burns: [], burnError: null, refunds: [], attested: null, used: new Set(), receives: 0, receiveError: null, gasWei: 10n ** 18n, minted: [] })
    await ctx.db.query('delete from cctp_transfers where address = $1', [ME])
    await ctx.redis.del(`rl:xc:new:${ME}`).catch(() => {})
  })

  it('burns to Polygon\'s domain and mints with the Polygon relayer; gas priced in POL', async () => {
    const t = await createTransfer(ctx, ME, { to: 'polygon', recipient: TO, amount: '10' })
    expect(t.transfer).toMatchObject({ to: 'polygon', toName: 'Polygon', networkFee: '0.01' }) // 0.00025 POL at $0.25 rounds up to a cent
    await ctx.db.query(`update payment_requests set status = 'paid', paid_tx = 'userpay', paid_by = $2 where id = $1`, [t.requestId, ME])
    await fundCctp(ctx, t.requestId, ME)
    expect(chain.burns).toEqual([{ units: 100_000_000n, to: TO, domain: 7 }])
    attest(10_000_000n, TO, 6) // a message for Base is not this transfer
    await cctpTick(ctx)
    expect(chain.receives).toBe(0)
    await ctx.db.query(`update cctp_transfers set status = 'burned', error = null, message_nonce = null where id = $1`, [t.transfer.id])
    attest(10_000_000n, TO, 7)
    await cctpTick(ctx)
    expect(chain.minted).toEqual(['polygon'])
  })

  it('refuses to start when the relayer cannot pay the mint', async () => {
    chain.gasWei = 0n
    await expect(createTransfer(ctx, ME, { to: 'polygon', recipient: TO, amount: '10' })).rejects.toThrow(/low on POL/)
  })
})

describe('swaps on arrival, with one approval', () => {
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx({ CCTP_ENABLED: '1', CCTP_FEE_BPS: '10', CCTP_CHAINS: 'base,polygon' })
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(chain, { burns: [], burnError: null, refunds: [], attested: null, used: new Set(), receives: 0, receiveError: null, gasWei: 10n ** 18n, minted: [], sends: [], fate: 'sent', sendError: null, quote: 1_000n * 10n ** 18n, home: 0 })
    await ctx.db.query('delete from cctp_transfers where address = $1', [ME])
  })
  const row = async (id: string) => (await ctx.db.query('select * from cctp_transfers where id = $1', [id])).rows[0]
  /** Paid, burned to the relayer, and attested by Circle. */
  const start = async () => {
    const t = await createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10', swap: { minOut: '990' } })
    await ctx.db.query(`update payment_requests set status = 'paid', paid_tx = 'userpay', paid_by = $2 where id = $1`, [t.requestId, ME])
    await fundCctp(ctx, t.requestId, ME)
    chain.attested = { message: '0xmsg', attestation: '0xatt', parsed: { destinationDomain: 6, mintRecipient: evmBytes32(RELAYER), amount: 10_000_000n, feeExecuted: 0n, nonce: '0xnonce' } }
    return t
  }
  const lateNow = (id: string) => ctx.db.query(`update cctp_transfers set swap_until = now() - interval '1 second' where id = $1`, [id])
  const comingBack = () => {
    chain.attested = { message: '0xback', attestation: '0xatt', parsed: { destinationDomain: 27, mintRecipient: contractBytes32(STELLAR_CCTP.testnet.forwarder), amount: 10_000_000n, feeExecuted: 0n, nonce: '0xb', hookData: forwarderHook((PM.kp as Keypair).publicKey()) } }
  }

  it('quotes the coin, the least and every fee, and takes 1 USDC', async () => {
    // Gas: (250k + 60k + 600k) at 1 gwei = 0.00091 ETH = $1.82; then 0.1% and the flat 0.09.
    expect(await swapQuote(ctx, 'base', '1')).toMatchObject({ asset: 'ETH', amountOut: '1000', minOut: '990', networkFee: '1.82', fee: '1.911', total: '2.911' })
  })

  it('refuses a least the price can no longer meet, before anything is signed', async () => {
    await expect(createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10', swap: { minOut: '999' } })).rejects.toMatchObject({ code: 'price_moved' })
    await expect(createTransfer(ctx, ME, { to: 'base', recipient: TO, amount: '10', swap: { minOut: '0' } })).rejects.toThrow(/least/)
  })

  it('burns to the relayer, swaps once to the person, and only then completes', async () => {
    const t = await start()
    expect(t.transfer).toMatchObject({ recipient: TO, swap: { asset: 'ETH', minOut: '990', state: null } })
    expect(chain.burns).toEqual([{ units: 100_000_000n, to: RELAYER, domain: 6 }])
    chain.fate = 'unknown'
    await cctpTick(ctx)
    await cctpTick(ctx)
    await lateNow(t.transfer.id) // even past the deadline, one that may have gone out is never repeated or sent back
    await cctpTick(ctx)
    expect(chain.sends).toEqual([`swap:10000000:${TO}`])
    expect(await row(t.transfer.id)).toMatchObject({ status: 'attested', swap_state: 'swapping' })
    chain.fate = 'sent'
    await cctpTick(ctx)
    await cctpTick(ctx)
    expect(chain.sends).toHaveLength(1)
    expect(chain.receives).toBe(1)
    const o = await row(t.transfer.id)
    expect(o).toMatchObject({ status: 'completed', swap_state: 'swapped', evm_pending: null })
    expect(publicTransfer(o).swap).toMatchObject({ out: '1001', state: 'swapped' })
    await ledgerTick(ctx)
    expect((await trail(ctx, 'cctp', t.transfer.id)).map((j) => j.step)).toEqual(['paid', 'fee', 'burned', 'minted'])
  })

  it('swaps again only after the first certainly failed', async () => {
    const t = await start()
    chain.fate = 'unknown'
    await cctpTick(ctx)
    chain.fate = 'dead'
    await ctx.db.query('select 1')
    const again = cctpTick(ctx)
    await again
    expect(chain.sends.length).toBeGreaterThan(1)
    chain.fate = 'sent'
    await cctpTick(ctx)
    expect((await row(t.transfer.id)).status).toBe('completed')
  })

  it('a swap that cannot be made gives back everything paid, fee included, on Stellar, once', async () => {
    const t = await start()
    chain.quote = 900n * 10n ** 18n // the price fell below the least agreed to
    await cctpTick(ctx)
    expect(chain.sends).toHaveLength(0)
    expect(await row(t.transfer.id)).toMatchObject({ status: 'attested', swap_state: 'swapping' })
    await lateNow(t.transfer.id)
    await cctpTick(ctx)
    expect(chain.sends).toEqual(['back:10000000'])
    expect((await row(t.transfer.id)).swap_state).toBe('coming_back')
    expect(chain.refunds).toHaveLength(0) // nothing is paid back before the USDC is home
    chain.attested = null
    await cctpTick(ctx)
    expect(chain.home).toBe(0)
    comingBack()
    await cctpTick(ctx)
    await cctpTick(ctx)
    expect(chain.home).toBe(1)
    const o = await row(t.transfer.id)
    expect(o).toMatchObject({ status: 'refunded', swap_state: 'returned' })
    // 10 + 0.01 + 0.09 + 1.82
    expect(o.refund_amount).toBe('11.92')
    expect(chain.refunds).toEqual([{ to: ME, units: 119_200_000n }])
    await ledgerTick(ctx)
    expect((await trail(ctx, 'cctp', t.transfer.id)).map((j) => j.step)).toEqual(['paid', 'fee', 'burned', 'came_back', 'fee_reversed', 'refunded'])
    await paymentsTick(ctx)
    const p = (await ctx.db.query(`select id from payment_intents where source = 'cctp' and source_id = $1`, [t.transfer.id])).rows[0]
    expect((await getPayment(ctx, { address: ME }, p.id))!.legs.map((l) => [l.step, l.status])).toContainEqual(['swap', 'failed'])
  })

  it('a message for someone else is never taken as the USDC coming back', async () => {
    const t = await start()
    chain.quote = 0n
    await cctpTick(ctx)
    await lateNow(t.transfer.id)
    await cctpTick(ctx)
    comingBack()
    chain.attested!.parsed.hookData = forwarderHook(ME)
    await cctpTick(ctx)
    expect(chain.home).toBe(0)
    expect(chain.refunds).toHaveLength(0)
  })

  it('a swap minted by the release before this one is still finished', async () => {
    const t = await start()
    await ctx.db.query(`update cctp_transfers set status = 'completed', mint_tx = '0xold', minted_units = '10000000' where id = $1`, [t.transfer.id])
    await cctpTick(ctx)
    expect(chain.receives).toBe(0)
    expect(chain.sends).toEqual([`swap:10000000:${TO}`])
    expect((await row(t.transfer.id)).swap_state).toBe('swapped')
  })
})
