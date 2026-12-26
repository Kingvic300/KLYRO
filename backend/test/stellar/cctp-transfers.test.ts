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
}))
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
}))
vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async (_ctx: unknown, id: string) => ({ ethereum: 2000, 'polygon-ecosystem-token': 0.25 })[id] ?? null }))
vi.mock('../../src/gateway/base', async (orig) => ({
  ...(await orig<object>()),
  evmWallet: (_ctx: unknown, id: string) => ({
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

const { cctpFee, cctpTick, createTransfer, fundCctp, routes } = await import('../../src/service/cctp/transfers')
const { evmBytes32 } = await import('../../src/service/cctp/cctp')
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
    expect(r.filter((x) => x.protocol === 'cctp' && x.from === 'stellar').map((x) => x.to)).toEqual(['ethereum', 'avalanche', 'optimism', 'arbitrum', 'base', 'polygon', 'unichain', 'linea', 'sonic', 'monad'])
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
