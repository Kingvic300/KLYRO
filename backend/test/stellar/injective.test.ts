/**
 * Injective, both ways, against a real database: a naira purchase delivered there (as USDC or INJ, once, or paid back), and INJ
 * sent to a person's address becoming USDC in Klyro (swapped once, burned once, the person's money before the fee).
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const RELAYER = '0x3333333333333333333333333333333333333333'
const w = vi.hoisted(() => ({
  burns: [] as { units: bigint; to: string; domain: number }[],
  burnError: null as Error | null,
  paid: [] as { to: string; units: bigint }[],
  inj: 0n,
  usdc: 0n,
  sends: [] as string[],
  fate: 'sent' as 'sent' | 'dead' | 'unknown',
  price: 5.2,
  routeDown: false,
  recorded: [] as Record<string, unknown>[],
}))
const pm = vi.hoisted(() => ({ kp: null as unknown }))

vi.mock('../../src/service/stellar/net', async (orig) => {
  const { Keypair } = await import('@stellar/stellar-sdk')
  pm.kp = Keypair.random()
  return { ...(await orig<object>()), stellarNet: () => ({ name: 'mainnet', xlmSac: 'CXLM', usdcSac: 'CUSDC', paymaster: pm.kp }), tokens: () => ({ USDC: { contract: 'CUSDC' }, XLM: { contract: 'CXLM' } }) }
})
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  paymasterTransfer: async (_n: unknown, _sac: string, to: string, units: bigint) => (w.paid.push({ to, units }), { hash: `pay${w.paid.length}` }),
}))
vi.mock('../../src/service/cctp/cctp', async (orig) => ({
  ...(await orig<object>()),
  burnFromStellar: async (_n: unknown, units: bigint, to: string, domain: number) => {
    if (w.burnError) throw w.burnError
    w.burns.push({ units, to, domain })
    return { hash: `burn${w.burns.length}` }
  },
  attestation: async () => null,
}))
vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async () => w.price }))
vi.mock('../../src/gateway/lifi', async (orig) => ({
  ...(await orig<object>()),
  lifiPrice: async (_c: unknown, dir: string, units: bigint) => {
    if (w.routeDown) throw new Error('no route')
    return { out: dir === 'toInj' ? (units * 10n ** 13n) / 52n : (units * 52n) / 10n ** 13n, gas: 2_400_000n }
  },
  lifiCall: async (_c: unknown, dir: string, units: bigint, p: { to: string; least: bigint }) => {
    const out = (units * 52n) / 10n ** 13n
    return out < p.least ? null : { to: '0xrouter', data: `${dir}:${p.to}`, value: units, out, gas: 1n }
  },
}))
const wallet = (address: string) => ({
  address,
  contracts: { tokenMessenger: '0xmessenger', chain: { id: 1776 } },
  gasPrice: async () => 200_000_000n,
  ethBalance: async () => (address === RELAYER ? 10n ** 18n : w.inj),
  usdcBalance: async () => w.usdc,
  allow: async () => {},
  burnCall: (p: { units: bigint; hookData: string }) => ({ to: '0xmessenger', data: `burn:${p.units}:${p.hookData}` }),
  transferCall: (to: string, units: bigint) => ({ to: '0xusdc', data: `fee:${units}:${to}` }),
  sendSaved: async (call: { data: string; value?: bigint }, save: (p: object) => Promise<void>) => {
    await save({ hash: `0x${Buffer.from(Keypair.random().rawPublicKey()).toString('hex')}`, raw: '0x', nonce: w.sends.length, at: Date.now() })
    w.sends.push(call.value ? `${call.data}:${call.value}` : call.data)
    if (call.value && w.fate === 'sent') [w.usdc, w.inj] = [w.usdc + (call.value * 52n) / 10n ** 13n, w.inj - call.value]
  },
  fateOf: async () => ({ state: w.fate }),
})
vi.mock('../../src/gateway/base', async (orig) => {
  const { privateKeyToAccount } = await import('viem/accounts')
  return { ...(await orig<object>()), evmWallet: () => wallet(RELAYER), evmWalletFor: (_c: unknown, _id: string, key: `0x${string}`) => wallet(privateKeyToAccount(key).address) }
})
vi.mock('../../src/service/stellar/onramp', async (orig) => ({ ...(await orig<object>()), onrampRate: async () => 1500 }))

const { bridgeOut, quoteTo, publicBuy, findDestination, assertRouteCap, healBuys } = await import('../../src/service/stellar/buy')
const { injectiveBuys, injectiveTransfer } = await import('../../src/service/stellar/buy-injective')
const { injectiveIn, injectiveInTick } = await import('../../src/service/cctp/injective-in')
const { stellarNet } = await import('../../src/service/stellar/net')
const { forwarderHook } = await import('../../src/service/cctp/cctp')

const TO = '0x1111111111111111111111111111111111111111'
let ctx: Ctx
beforeAll(async () => {
  ctx = await testCtx({ CCTP_ENABLED: '1', CCTP_FEE_BPS: '10', CCTP_CHAINS: 'base,injective', BASE_RELAYER_KEY: `0x${'42'.repeat(32)}` })
  ;(ctx.cfg as { STELLAR_NETWORK: string }).STELLAR_NETWORK = 'mainnet'
})
afterAll(async () => {
  if (ctx) await closeCtx(ctx)
})
beforeEach(() => void Object.assign(w, { burns: [], burnError: null, paid: [], inj: 0n, usdc: 0n, sends: [], fate: 'sent', price: 5.2, routeDown: false }))
const newAccount = () => StrKey.encodeContract(Keypair.random().rawPublicKey())

describe('buying on Injective with naira', () => {
  const dest = (symbol: string) => ({ ...injectiveBuys(ctx).find((d) => d.symbol === symbol)!, recipient: TO })
  let seq = 0
  const order = async (symbol: string, deliver = '20') => {
    const d = dest(symbol)
    const id = `onr_t${Date.now()}${seq++}`
    const { rows } = await ctx.db.query(
      `insert into onramp_orders (id, address, network, customer_ref, linq_order_id, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, status, received_tx, dest_asset, dest_chain, dest_symbol, dest_decimals, dest_token, dest_recipient)
       values ($1,$2,'mainnet','c',$1,$3,'0',$3,'30000','1500','b','1','n',now(),'received',$1,$4,'injective',$5,$6,$7,$8) returning *`,
      [id, newAccount(), deliver, d.assetId, d.symbol, d.decimals, d.token, TO],
    )
    return rows[0]
  }
  const now = async (id: string) => (await ctx.db.query('select * from onramp_orders where id = $1', [id])).rows[0]
  const shown = async (id: string) => {
    const o = await now(id)
    return publicBuy(o, null, await injectiveTransfer(ctx, o))
  }

  it('offers both coins, to an address the buyer types', () => {
    expect(injectiveBuys(ctx).map((d) => [d.symbol, d.typed, d.recipient])).toEqual([['INJ', true, ''], ['USDC', true, '']])
    expect(injectiveBuys({ ...ctx, cfg: { ...ctx.cfg, CCTP_CHAINS: 'base' } } as Ctx)).toEqual([])
    expect(injectiveBuys({ ...ctx, cfg: { ...ctx.cfg, LIFI_ENABLED: false } } as Ctx).map((d) => d.symbol)).toEqual(['USDC'])
    expect(() => assertRouteCap(ctx, dest('INJ'), 100_001)).toThrow(/at most/)
  })
  it('goes to the wallet of their own when they have one there, with no address to type', () => {
    const d = injectiveBuys(ctx, TO)
    expect(d.map((x) => [x.symbol, x.typed, x.recipient])).toEqual([['INJ', undefined, TO], ['USDC', undefined, TO]])
  })
  it('refuses an address that is not one there', async () => {
    const list = vi.spyOn(await import('../../src/service/stellar/bridge'), 'bridgeOff').mockReturnValue(null)
    await expect(findDestination(ctx, newAccount(), 'klyro:injective:inj', 'inj1wrong')).rejects.toThrow()
    list.mockRestore()
  })
  it('quotes what arrives with every fee out of it', async () => {
    const q = await quoteTo(ctx, dest('USDC'), 30_000, false) // 20 USDC
    const total = Number(q.expectedOut) + Number(q.fees.klyroUsdc) + Number(q.fees.bridgeUsdc)
    expect(total).toBeCloseTo(20, 5)
    expect(Number(q.fees.klyroUsdc)).toBeGreaterThanOrEqual(0.09)
    const inj = await quoteTo(ctx, dest('INJ'), 30_000, false)
    expect(Number(inj.expectedOut)).toBeCloseTo(Number(q.expectedOut) / 5.2, 2)
    expect(Number(inj.minOut) / Number(inj.expectedOut)).toBeCloseTo(0.99, 6)
    await expect(quoteTo(ctx, dest('INJ'), 1_500, false)).rejects.toMatchObject({ code: 'below_minimum' })
  })
  it('says the least naira that works, and that amount does work', async () => {
    for (const symbol of ['INJ', 'USDC']) {
      const e = await quoteTo(ctx, dest(symbol), 1_000, false).catch((x) => x)
      expect(e).toMatchObject({ code: 'below_minimum', extra: { minNgn: expect.any(Number) } })
      expect(e.message).toContain(e.extra.minNgn.toLocaleString('en-NG'))
      expect(Number((await quoteTo(ctx, dest(symbol), e.extra.minNgn, false)).expectedOut)).toBeGreaterThan(0)
      // Not padded: a few hundred naira less is refused.
      await expect(quoteTo(ctx, dest(symbol), e.extra.minNgn - 200, false)).rejects.toMatchObject({ code: 'below_minimum' })
    }
  })
  it('burns once for the buyer, however often the order is taken up, and is complete only when it arrived', async () => {
    const o = await order('USDC')
    const r = await bridgeOut(ctx, stellarNet(ctx)!, o)
    expect(r).toMatchObject({ status: 'delivered', delivered_tx: 'burn1' })
    // A crash before the order was marked: taken up again.
    await ctx.db.query(`update onramp_orders set status = 'received', delivered_tx = null where id = $1`, [o.id])
    await bridgeOut(ctx, stellarNet(ctx)!, await now(o.id))
    expect(w.burns).toHaveLength(1)
    expect(w.burns[0]).toMatchObject({ to: TO, domain: 29 })
    expect(w.paid).toEqual([])
    const t = (await injectiveTransfer(ctx, o))!
    expect(Number(t.amount) + Number(t.fee)).toBeCloseTo(20, 7)
    expect(await shown(o.id)).toMatchObject({ stage: 'SETTLING', to: { chainName: 'Injective', symbol: 'USDC', recipient: TO } })
    await ctx.db.query(`update cctp_transfers set status = 'completed', mint_tx = '0xmint', minted_units = '19000000' where id = $1`, [t.id])
    expect(await shown(o.id)).toMatchObject({ stage: 'COMPLETED', expectedOut: '19', destTx: '0xmint' })
  })
  it('for INJ, burns to the relayer with the buyer as the one the swap pays', async () => {
    const o = await order('INJ')
    await bridgeOut(ctx, stellarNet(ctx)!, o)
    expect(w.burns[0]!.to).toBe(RELAYER)
    expect(await injectiveTransfer(ctx, o)).toMatchObject({ swap_to: TO, swap_asset: 'INJ', status: 'burned' })
  })
  it('waits for a route that is down for a moment, then delivers INJ', async () => {
    const o = await order('INJ')
    w.routeDown = true
    expect(await bridgeOut(ctx, stellarNet(ctx)!, o)).toMatchObject({ status: 'received', delivered_tx: null })
    w.routeDown = false
    // Not before its turn.
    await bridgeOut(ctx, stellarNet(ctx)!, await now(o.id))
    expect([w.burns.length, w.paid.length]).toEqual([0, 0])
    await ctx.redis.del(`buy:wait:${o.id}`)
    expect(await bridgeOut(ctx, stellarNet(ctx)!, await now(o.id))).toMatchObject({ status: 'delivered' })
    expect([w.burns.length, w.paid.length]).toEqual([1, 0])
  })
  it('gives USDC on Stellar when the route stays down before anything moved', async () => {
    const o = await order('INJ')
    w.routeDown = true
    for (let i = 1; i < 8; i++) {
      expect(await bridgeOut(ctx, stellarNet(ctx)!, await now(o.id))).toMatchObject({ status: 'received', delivered_tx: null })
      await ctx.redis.del(`buy:wait:${o.id}`)
    }
    expect(await bridgeOut(ctx, stellarNet(ctx)!, o)).toMatchObject({ status: 'delivered', error: expect.stringMatching(/delivered as USDC/) })
    expect(w.burns).toEqual([])
    expect(w.paid).toEqual([{ to: o.address, units: 200_000_000n }])
    expect(await shown(o.id)).toMatchObject({ stage: 'COMPLETED', to: { symbol: 'USDC' }, expectedOut: '20' })
  })
  it('pays back everything, once, when the burn did not go out', async () => {
    const o = await order('USDC')
    w.burnError = new Error('deposit_for_burn simulation failed')
    await bridgeOut(ctx, stellarNet(ctx)!, o)
    await healBuys(ctx)
    expect(w.paid).toEqual([{ to: o.address, units: 200_000_000n }])
    expect(await shown(o.id)).toMatchObject({ stage: 'REFUNDED', refund: { usdc: '20' } })
  })
  it('never pays a second way when the burn may have gone out', async () => {
    const o = await order('USDC')
    w.burnError = new Error('fetch failed')
    await bridgeOut(ctx, stellarNet(ctx)!, o)
    expect(w.paid).toEqual([])
    expect(await shown(o.id)).toMatchObject({ stage: 'SETTLING' })
  })
})

describe('INJ into USDC', () => {
  const INJ = 10n ** 18n
  let me: string
  const swaps = async () => (await ctx.db.query('select * from injective_swaps where address = $1 order by created_at', [me])).rows
  const tick = async () => {
    // Only this test's address, and always due.
    await ctx.db.query(`update injective_addresses set checked_at = now() - interval '1 minute' where address = $1`, [me])
    await injectiveInTick(ctx)
  }
  beforeEach(async () => {
    await ctx.db.query('delete from injective_swaps')
    await ctx.db.query('delete from injective_addresses')
    me = newAccount()
  })

  it('gives each account its own address, always the same one', async () => {
    const a = await injectiveIn(ctx, me)
    expect(a.address).toMatch(/^inj1/)
    expect((await injectiveIn(ctx, me)).address).toBe(a.address)
    expect((await injectiveIn(ctx, newAccount())).address).not.toBe(a.address)
    // Nobody Klyro knows, or wallets there off: no wallet of their own to show.
    expect(a.own).toBeNull()
    expect(JSON.stringify(a)).not.toContain('42'.repeat(8))
  })
  it('swaps what came, burns it for that account, then takes the fee, each once', async () => {
    await injectiveIn(ctx, me)
    w.inj = 4n * INJ
    for (let i = 0; i < 4; i++) await tick()
    const kept = 5n * 10n ** 15n
    const got = ((4n * INJ - kept) * 52n) / 10n ** 13n
    const fee = 20_754n + 1n + 90_000n // 0.1% rounded up, and 0.09
    const [o] = await swaps()
    expect(o).toMatchObject({ status: 'done', usdc_units: String(got) })
    expect(Math.abs(Number(o.fee_units) - Number(fee))).toBeLessThanOrEqual(30)
    const burned = got - BigInt(o.fee_units)
    expect(w.sends).toEqual([`${w.sends[0]}`, `burn:${burned}:${forwarderHook(me)}`, `fee:${o.fee_units}:${RELAYER}`])
    expect(w.sends[0]).toMatch(new RegExp(`^toUsdc:0x[0-9a-fA-F]{40}:${4n * INJ - kept}$`))
    const b = (await ctx.db.query('select * from cctp_burns where burn_tx = $1', [o.burn_tx])).rows
    expect(b).toHaveLength(1)
    expect(b[0]).toMatchObject({ address: me, network: 'injective', from_amount: '4', from_asset: 'INJ' })
    expect((await injectiveIn(ctx, me)).swaps[0]).toMatchObject({ stage: 'moving', inj: '4' })
  })
  it('leaves too little, and a poor price, where they are', async () => {
    await injectiveIn(ctx, me)
    w.inj = INJ / 4n
    await tick()
    expect(await swaps()).toEqual([])
    w.inj = INJ
    w.price = 6 // the exchange pays 13% less than the market
    await tick()
    expect(w.sends).toEqual([])
    expect((await swaps())[0]).toMatchObject({ status: 'swapping', error: expect.stringMatching(/poor/) })
    w.price = 5.2
    await tick()
    expect((await swaps())[0].status).toBe('done')
  })
  it('waits on a transaction it cannot see, and repeats one only when it certainly failed', async () => {
    await injectiveIn(ctx, me)
    w.inj = INJ
    w.fate = 'unknown'
    await tick()
    await tick()
    await tick()
    expect(w.sends).toHaveLength(1)
    w.fate = 'dead'
    await tick()
    expect(w.sends.length).toBeGreaterThan(1)
    expect((await swaps())[0].status).toBe('swapping')
  })
  it('does nothing while it is switched off', async () => {
    await injectiveIn(ctx, me)
    w.inj = INJ
    const off = { ...ctx, cfg: { ...ctx.cfg, CCTP_CHAINS: 'base' } } as Ctx
    await injectiveInTick(off)
    await expect(injectiveIn(off, me)).rejects.toMatchObject({ code: 'injective_off' })
    expect(await swaps()).toEqual([])
  })
})
