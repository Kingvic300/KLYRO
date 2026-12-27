/**
 * Klyro's own fees where a send carries them: Bitcoin (built on the phone), a small cash-out, a bridge paid
 * from Sui, GNOT. Also Injective's two address spellings. Pure except the Sui order lookup, which uses the real database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as btc from '@scure/btc-signer'
import { bech32 } from '@scure/base'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { buildSend, klyroFeeOn, planSend, vbytesOf, type Utxo } from '../../../frontend/src/lib/btcSend'
import { evmFromInj } from '../../../frontend/src/lib/injective'
import type { Ctx } from '../../src/configuration/context'
import { btcSendFee } from '../../src/gateway/btc'
import { EVM_CCTP, mintGasOn } from '../../src/gateway/base'
import { GnoWalletService } from '../../src/service/gno-wallet.service'
import { cashoutFee } from '../../src/service/stellar/cashout'
import { paysBridge, walletBridgeFee } from '../../src/service/sui/bridge-fee'
import { closeCtx, testCtx } from '../helpers'

const KLYRO = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
const k = { address: KLYRO, bps: 30, minSats: 546 }
const coin = (value: number, n = 1): Utxo => ({ txid: String(n).padStart(64, '0'), vout: 0, value, confirmed: true })
const adds = (u: Utxo[], p: { picked: Utxo[]; send: number; fee: number; klyro: number; change: number }) => expect(p.send + p.fee + p.klyro + p.change).toBe(p.picked.reduce((n, x) => n + x.value, 0))

describe('Bitcoin send fee', () => {
  it('is 0.3%, never under the smallest output, and nothing without an address', () => {
    expect(klyroFeeOn(1_000_000, k)).toBe(3_000)
    expect(klyroFeeOn(50_000, k)).toBe(546)
    expect(klyroFeeOn(1_000_000, null)).toBe(0)
  })
  it('refuses a fee the server has no business asking for', () => {
    expect(() => klyroFeeOn(1_000_000, { ...k, bps: 500 })).toThrow(/does not look right/)
    expect(() => klyroFeeOn(10_000, { ...k, minSats: 6_000 })).toThrow(/does not look right/)
  })
  it('every satoshi is accounted for, and the network fee covers the extra output', () => {
    for (const [value, sats] of [[2_000_000, 1_000_000], [102_000, 100_000], [101_300, 100_000]] as const) {
      const p = planSend([coin(value)], sats, 3, false, k)
      adds([], p)
      expect(p.send).toBe(sats)
      expect(p.klyro).toBe(klyroFeeOn(sats, k))
      expect(p.fee).toBeGreaterThanOrEqual(Math.ceil(vbytesOf(1, p.change ? 3 : 2) * 3))
    }
  })
  it('sending everything leaves room for it', () => {
    for (const value of [20_000, 182_000, 5_000_000]) {
      const p = planSend([coin(value), coin(9_000, 2)], 0, 2, true, k)
      adds([], p)
      expect(p.change).toBe(0)
      expect(p.klyro).toBe(klyroFeeOn(p.send, k))
    }
  })
  it('sends that cannot cover it are refused, and without a fee nothing changed', () => {
    expect(() => planSend([coin(100_400)], 100_000, 2, false, k)).toThrow(/plus the fees/)
    expect(planSend([coin(100_400)], 100_000, 2, false)).toMatchObject({ send: 100_000, klyro: 0, change: 0, fee: 400 })
  })
  it('the signed transaction pays exactly the recipient, Klyro and the change', () => {
    const key = new Uint8Array(32).fill(7)
    const from = btc.p2wpkh(secp256k1.getPublicKey(key, true), btc.NETWORK).address!
    const to = btc.p2wpkh(secp256k1.getPublicKey(new Uint8Array(32).fill(8), true), btc.NETWORK).address!
    const b = buildSend({ key, from, to, sats: 1_000_000, feeRate: 4, utxos: [coin(3_000_000)], klyro: k })
    const tx = btc.Transaction.fromRaw(Buffer.from(b.hex, 'hex'))
    const outs = Array.from({ length: tx.outputsLength }, (_, i) => [tx.getOutputAddress(i, btc.NETWORK), Number(tx.getOutput(i).amount)])
    expect(outs).toEqual([[to, 1_000_000], [KLYRO, 3_000], [from, b.change]])
    expect(b.fee).toBeGreaterThanOrEqual(b.vbytes * 4)
  })
  it('the server offers it only for a valid address', () => {
    const at = (BTC_FEE_ADDRESS?: string) => btcSendFee({ cfg: { BTC_FEE_ADDRESS, BTC_FEE_BPS: 30, BTC_FEE_MIN_SATS: 546 }, log: { error: () => {} } } as never)
    expect(at()).toBeNull()
    expect(at('bc1qnope')).toBeNull()
    expect(at(KLYRO)).toEqual(k)
  })
})

describe('cash-out fee', () => {
  const at = (bps: number) => ({ cfg: { STELLAR_CASHOUT_FEE_BPS: bps, STELLAR_CASHOUT_FEE_MAX_USDC: 5 } }) as never
  it('has a minimum in the app only, still a cap, and none when switched off', () => {
    expect(cashoutFee(at(50), '1', 0.02)).toBe('0.02')
    expect(cashoutFee(at(50), '1')).toBe('0.005') // Connect payouts and bills
    expect(cashoutFee(at(50), '100', 0.02)).toBe('0.5')
    expect(cashoutFee(at(50), '5000', 0.02)).toBe('5')
    expect(cashoutFee(at(0), '1', 0.02)).toBeNull()
  })
})

describe('Injective', () => {
  const bytes = Buffer.from('00112233445566778899aabbccddeeff00112233', 'hex')
  const inj = bech32.encode('inj', bech32.toWords(bytes))
  it('reads inj1… as the 0x account it is, and nothing else', () => {
    expect(evmFromInj(inj)).toBe(`0x${bytes.toString('hex')}`)
    expect(evmFromInj(` ${inj} `)).toBe(`0x${bytes.toString('hex')}`)
    expect(evmFromInj(inj.slice(0, -1) + (inj.endsWith('q') ? 'p' : 'q'))).toBeNull() // a typing mistake
    expect(evmFromInj(bech32.encode('inj', bech32.toWords(Buffer.alloc(32, 1))))).toBeNull() // a contract
    expect(evmFromInj(bech32.encode('cosmos', bech32.toWords(bytes)))).toBeNull()
    expect(evmFromInj('0x00112233445566778899aabbccddeeff00112233')).toBeNull()
  })
  it('is priced for the gas its mints really use', () => {
    expect(EVM_CCTP.injective.mainnet.chain.id).toBe(1776)
    expect(mintGasOn('injective')).toBeGreaterThan((561_000n * 13n) / 10n)
    expect(mintGasOn('base')).toBe(250_000n)
  })
})

describe('with the database', () => {
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx({ STELLAR_BRIDGE_FEE_BPS: '30' })
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  it("a Sui payment owes the bridge percentage only when it pays this wallet's own open order", async () => {
    const [me, to] = ['GSENDFEES', `0x${'aB'.repeat(32)}`]
    await ctx.db.query('delete from bridge_orders where address = $1', [me])
    await ctx.db.query(
      `insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline, origin_chain, origin_address, origin_decimals)
       values ('brg_sendfees', $1, 'mainnet', 'USDC', '10', 'x', 'base', 'USDC', '0x1', $2, '', $2, '1', '1', 6, now() + interval '1 hour', 'sui', '0x2', 6)`,
      [me, to],
    )
    expect(await paysBridge(ctx, me, to.toLowerCase(), 'USDC')).toBe(true)
    expect(await paysBridge(ctx, me, to, 'SUI')).toBe(false)
    expect(await paysBridge(ctx, 'GOTHER', to, 'USDC')).toBe(false)
    await ctx.db.query(`update bridge_orders set status = 'deposited' where id = 'brg_sendfees'`)
    expect(await paysBridge(ctx, me, to, 'USDC')).toBe(false)
    await ctx.db.query('delete from bridge_orders where address = $1', [me])
    expect(walletBridgeFee(ctx, 10_000_000n)).toBe(30_000n)
    expect(walletBridgeFee(ctx, 1n)).toBe(1n)
  })
  it('GNOT: a cent, or half the network fee, whichever is more, and never above 1 GNOT', async () => {
    const G = bech32.encode('g', bech32.toWords(Buffer.alloc(20, 3)))
    const at = async (address: string | undefined, price: string) => {
      await ctx.redis.set('gno:desk:price', price, 'EX', 30)
      return (await new GnoWalletService({ ...ctx, cfg: { ...ctx.cfg, GNO_FEE_ADDRESS: address, EVM_FEE_MIN_USD: 0.01 } } as Ctx).sendFee()).fee
    }
    expect(await at(undefined, '0.05')).toBeNull()
    expect(await at('g1nope', '0.05')).toBeNull()
    expect(await at(G, '0.05')).toEqual({ address: G, ugnot: '200000' })
    expect(await at(G, '100')).toEqual({ address: G, ugnot: '2500' })
    expect(await at(G, '0.0001')).toEqual({ address: G, ugnot: '1000000' })
    await ctx.redis.del('gno:desk:price')
  })
})
