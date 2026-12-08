/**
 * Naira through Paycrest and CCTP: the cash-out and buy state machines against a real database,
 * with Paycrest, Base and Circle mocked. Each step must happen once, in order, and every failure
 * after the USDC leaves Stellar must send it back.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'
import type { Ctx } from '../../src/configuration/context'

const calls: string[] = []
const pc = {
  offramp: vi.fn(),
  onramp: vi.fn(),
  order: vi.fn(),
}
const base = {
  address: '0xf6ccb09565df5cd35e986ab85d7d106b9ea24015',
  transferUsdc: vi.fn(async (to: string, units: bigint) => (calls.push(`base-transfer ${to} ${units}`), '0xsend')),
  usdcBalance: vi.fn(async () => 1_000_000_000n),
}
const cctp = {
  toBase: vi.fn(),
  toStellar: vi.fn(),
}

vi.mock('../../src/gateway/paycrest', async (orig) => ({
  ...(await orig<object>()),
  paycrestOff: () => null,
  paycrestBanks: async () => [{ name: 'GTBank', code: 'GTBINGLA' }],
  paycrestAccountName: async (_c: unknown, _b: string, acct: string) => (acct === '0000000000' ? null : 'ADA OBI'),
  paycrestRate: async (_c: unknown, side: string) => ({ rate: side === 'sell' ? 1500 : 1520, providerIds: [] }),
  paycrestOfframp: (...a: unknown[]) => pc.offramp(...a),
  paycrestOnramp: (...a: unknown[]) => pc.onramp(...a),
  paycrestOrder: (...a: unknown[]) => pc.order(...a),
}))
vi.mock('../../src/gateway/base', () => ({ baseWallet: () => base }))
vi.mock('../../src/service/cctp/cctp', async (orig) => ({
  ...(await orig<object>()),
  burnFromStellar: vi.fn(async (_n: unknown, units: bigint, to: string) => (calls.push(`stellar-burn ${units} ${to}`), { hash: 'sburn' })),
  sendToStellar: vi.fn(async (_w: unknown, _n: unknown, units: bigint, to: string) => (calls.push(`base-burn ${units} ${to}`), '0xbburn')),
  completeToBase: (...a: unknown[]) => cctp.toBase(...a),
  completeToStellar: (...a: unknown[]) => cctp.toStellar(...a),
}))
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  paymasterTransfer: vi.fn(async (_n: unknown, _sac: string, to: string, amount: bigint) => (calls.push(`stellar-transfer ${to} ${amount}`), { hash: 'stx' })),
}))
vi.mock('../../src/service/stellar/net', async (orig) => ({
  ...(await orig<object>()),
  stellarNet: () => ({ name: 'mainnet', usdcIssuer: 'GISSUER', paymaster: Keypair.random(), usdcSac: 'CUSDC' }),
  tokens: () => ({ USDC: { contract: 'CUSDC' }, XLM: { contract: 'CXLM' } }),
}))

const { fundCashout, refresh: refreshCashout } = await import('../../src/service/stellar/cashout')
const { refresh: refreshOnramp, saveProfile, openOrder, loadProfile } = await import('../../src/service/stellar/onramp')

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const store = new Map<string, string>()
const redis = { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => void store.set(k, v), del: async (k: string) => void store.delete(k) }
const ctx = {
  db,
  redis,
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  cfg: { STELLAR_KEY_SECRET: 'test-key-secret-0123456789', KYC_HASH_SECRET: 'test-kyc-secret', STELLAR_CASHOUT_FEE_BPS: 20, STELLAR_ONRAMP_FEE_BPS: 20, NAIRA_CASHOUT_NETWORK_USDC: '0.1', STELLAR_ONRAMP_ENABLED: true },
} as unknown as Ctx
const A = 'C' + 'N'.repeat(55)
const B = 'C' + 'M'.repeat(55)

async function cashout(id: string, amountUsdc = '10', feeUsdc = '0.12') {
  await db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at, status, paid_by, paid_at) values ($1,'mainnet','GPAY','USDC',$2,'x', now() + interval '1 hour','paid',$3, now())`, [`req_${id}`, String(Number(amountUsdc) + Number(feeUsdc)), A])
  await db.query(
    `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, fee_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, request_id)
     values ($1,$2,'mainnet','15000',$3,$4,'1500','GTBINGLA','GTBank','6789','ADA OBI','', now() + interval '30 minutes', $5)`,
    [id, A, amountUsdc, feeUsdc, `req_${id}`],
  )
  store.set(`cashout:acct:${id}`, '0123456789')
}
const co = async (id: string) => (await db.query('select * from cashout_orders where id = $1', [id])).rows[0]
const on = async (id: string) => (await db.query('select * from onramp_orders where id = $1', [id])).rows[0]

const clean = async () => {
  await db.query(`delete from cashout_orders where address in ($1, $2)`, [A, B])
  await db.query(`delete from payment_requests where id like 'req_nt_%'`)
  await db.query(`delete from onramp_orders where address in ($1, $2)`, [A, B])
  await db.query(`delete from naira_profiles where address in ($1, $2)`, [A, B])
}
beforeAll(async () => {
  await migrate(db)
  await clean()
})
afterAll(async () => {
  await clean()
  await db.end()
})
beforeEach(() => {
  calls.length = 0
  vi.clearAllMocks()
})

describe('cash-out through Paycrest', () => {
  it('burns on Stellar, receives on Base, pays Paycrest, and settles', async () => {
    await cashout('nt_ok')
    const f = await fundCashout(ctx, 'req_nt_ok', A)
    expect(f?.status).toBe('deposited')
    // 10.12 USDC = 101 200 000 stroops, sent whole to Klyro's Base wallet.
    expect(calls).toEqual([`stellar-burn 101200000 ${base.address}`])
    expect((await co('nt_ok')).bridge_tx).toBe('sburn')

    // Circle has not attested yet: nothing moves, and the next tick tries again.
    cctp.toBase.mockResolvedValueOnce(null)
    let o = await refreshCashout(ctx, await co('nt_ok'))
    expect(o.base_mint_tx).toBeNull()

    cctp.toBase.mockResolvedValueOnce({ hash: '0xmint', cctpUnits: 10_120_000n })
    pc.offramp.mockResolvedValueOnce({ id: 'pc_1', status: 'initiated', rate: '1500', providerAccount: { network: 'base', receiveAddress: '0x' + 'a'.repeat(40), amountToTransfer: '10.05' } })
    o = await refreshCashout(ctx, await co('nt_ok'))
    expect(pc.offramp.mock.calls[0][1]).toMatchObject({ amountNgn: '15000', reference: 'nt_ok', refundAddress: base.address, bank: { institution: 'GTBINGLA', accountNumber: '0123456789', accountName: 'ADA OBI' } })
    expect(calls.at(-1)).toBe(`base-transfer 0x${'a'.repeat(40)} 10050000`)
    expect(o).toMatchObject({ status: 'processing', base_mint_tx: '0xmint', base_received_usdc: '10.12', paycrest_order_id: 'pc_1', base_send_tx: '0xsend', amount_usdc: '10.05' })
    expect(store.has('cashout:acct:nt_ok')).toBe(false)

    pc.order.mockResolvedValueOnce({ id: 'pc_1', status: 'settled' })
    o = await refreshCashout(ctx, await co('nt_ok'))
    expect(o).toMatchObject({ status: 'success', paid_ngn: '15000' })
    // Done: nothing more happens.
    await refreshCashout(ctx, o)
    expect(pc.order).toHaveBeenCalledTimes(1)
  })

  it('sends everything back over CCTP when the rate moved past what reached Base', async () => {
    await cashout('nt_rate')
    await fundCashout(ctx, 'req_nt_rate', A)
    cctp.toBase.mockResolvedValueOnce({ hash: '0xmint', cctpUnits: 10_120_000n })
    pc.offramp.mockResolvedValueOnce({ id: 'pc_2', status: 'initiated', rate: '1400', providerAccount: { network: 'base', receiveAddress: '0x' + 'b'.repeat(40), amountToTransfer: '10.72' } })
    let o = await refreshCashout(ctx, await co('nt_rate'))
    expect(o).toMatchObject({ status: 'refunding', refund_amount: '10.12' })
    expect(calls.some((c) => c.startsWith('base-transfer'))).toBe(false)

    o = await refreshCashout(ctx, o)
    expect(calls.at(-1)).toBe(`base-burn 10120000 ${A}`)
    expect(o.refund_bridge_tx).toBe('0xbburn')

    cctp.toStellar.mockResolvedValueOnce({ hash: 'smint', stellarUnits: 101_200_000n })
    o = await refreshCashout(ctx, o)
    expect(o).toMatchObject({ status: 'refunded', refund_tx: 'smint', refund_amount: '10.12' })
  })

  it('returns a payout Paycrest refunded, with Klyro fee, less the network fee Paycrest spent', async () => {
    await cashout('nt_pref')
    await fundCashout(ctx, 'req_nt_pref', A)
    cctp.toBase.mockResolvedValueOnce({ hash: '0xmint', cctpUnits: 10_120_000n })
    pc.offramp.mockResolvedValueOnce({ id: 'pc_3', status: 'initiated', rate: '1500', providerAccount: { network: 'base', receiveAddress: '0x' + 'c'.repeat(40), amountToTransfer: '10.05' } })
    await refreshCashout(ctx, await co('nt_pref'))
    pc.order.mockResolvedValueOnce({ id: 'pc_3', status: 'refunded', amountReturned: '10' })
    const o = await refreshCashout(ctx, await co('nt_pref'))
    // 10 returned by Paycrest + 0.07 left on Base from what arrived (10.12 − 10.05).
    expect(o).toMatchObject({ status: 'refunding', refund_amount: '10.07' })
  })

  it('pays the user back on Stellar at once when the burn fails', async () => {
    await cashout('nt_burnfail')
    const { burnFromStellar } = await import('../../src/service/cctp/cctp')
    vi.mocked(burnFromStellar).mockRejectedValueOnce(new Error('rpc down'))
    const f = await fundCashout(ctx, 'req_nt_burnfail', A)
    expect(f?.status).toBe('failed')
    expect(calls.at(-1)).toBe(`stellar-transfer ${A} 101200000`)
    expect(await co('nt_burnfail')).toMatchObject({ status: 'refunded', refund_tx: 'stx', deposit_tx: null })
  })

  it('never pays Paycrest twice when two workers race', async () => {
    await cashout('nt_race')
    await fundCashout(ctx, 'req_nt_race', A)
    cctp.toBase.mockResolvedValue({ hash: '0xmint', cctpUnits: 10_120_000n })
    pc.offramp.mockResolvedValue({ id: 'pc_race', status: 'initiated', rate: '1500', providerAccount: { network: 'base', receiveAddress: '0x' + 'd'.repeat(40), amountToTransfer: '10.05' } })
    const row = await co('nt_race')
    await Promise.all([refreshCashout(ctx, row), refreshCashout(ctx, row)])
    expect(pc.offramp).toHaveBeenCalledTimes(1)
    expect(calls.filter((c) => c.startsWith('base-transfer'))).toHaveLength(1)
    cctp.toBase.mockReset()
    pc.offramp.mockReset()
  })
})

describe('buying USDC with naira through Paycrest', () => {
  const details = { birthDate: '1990-05-01', idType: 'BVN' as const, idNumber: '22233344455', idName: 'Obi Ada', bankCode: 'GTBINGLA', accountNumber: '0123456789' }

  it('keeps a profile sealed, with the name from the bank, one ID per wallet', async () => {
    const p = await saveProfile(ctx, A, details)
    expect(p).toMatchObject({ full_name: 'ADA OBI', id_type: 'BVN', id_last4: '4455', refund_bank: 'GTBank', refund_last4: '6789', id_name: 'Obi Ada', name_match: true, flagged_at: null })
    expect(p.sealed).not.toContain('22233344455')
    expect(p.sealed).not.toContain('0123456789')
    await expect(saveProfile(ctx, B, details)).rejects.toMatchObject({ code: 'kyc_in_use' })
    await expect(saveProfile(ctx, B, { ...details, idNumber: '99988877766', birthDate: '2015-01-01' })).rejects.toMatchObject({ code: 'too_young' })
    await expect(saveProfile(ctx, B, { ...details, idNumber: '99988877766', accountNumber: '0000000000' })).rejects.toMatchObject({ code: 'bank_not_found' })
  })

  it('flags a profile whose ID name does not match the bank, and clears the flag once it does', async () => {
    const C = 'GCFLAGGEDNAMEPROFILE'
    const bad = await saveProfile(ctx, C, { ...details, idNumber: '55566677788', idName: 'Chidi Okeke' })
    expect(bad).toMatchObject({ name_match: false, id_name: 'Chidi Okeke' })
    expect(bad.flagged_at).toBeInstanceOf(Date)
    const good = await saveProfile(ctx, C, { ...details, idNumber: '55566677788', idName: 'Ada Obi' })
    expect(good).toMatchObject({ name_match: true, flagged_at: null })
  })

  it('orders from Paycrest with the KYC, then bridges the USDC less the fee to the account', async () => {
    pc.onramp.mockResolvedValueOnce({ id: 'pco_1', status: 'initiated', rate: '1520', providerAccount: { institution: 'GTBINGLA', accountIdentifier: '9988776655', accountName: 'PAYCREST', amountToTransfer: '15200', currency: 'NGN', validUntil: new Date(Date.now() + 1800_000).toISOString() } })
    let o = await openOrder(ctx, { profileKey: A, amountNgn: 15200, deliverTo: A })
    expect(pc.onramp.mock.calls[0][1]).toMatchObject({
      amountUsdc: '10',
      deliverTo: base.address,
      refund: { institution: 'GTBINGLA', accountNumber: '0123456789', accountName: 'ADA OBI' },
      kyc: { fullName: 'ADA OBI', birthDate: '1990-05-01', idType: 'BVN', idNumber: '22233344455' },
    })
    expect(o).toMatchObject({ status: 'awaiting_payment', amount_usdc: '10', fee_usdc: '0.02', deliver_usdc: '9.98', amount_ngn: '15200', pay_bank: 'GTBank', pay_account: '9988776655' })

    pc.order.mockResolvedValueOnce({ id: 'pco_1', status: 'pending' })
    o = await refreshOnramp(ctx, o)
    expect(o.status).toBe('processing')

    pc.order.mockResolvedValueOnce({ id: 'pco_1', status: 'settled' })
    o = await refreshOnramp(ctx, o)
    expect(calls.at(-1)).toBe(`base-burn 9980000 ${A}`)
    expect(o).toMatchObject({ status: 'received', bridge_tx: '0xbburn' })

    cctp.toStellar.mockResolvedValueOnce(null)
    o = await refreshOnramp(ctx, o)
    expect(o.delivered_tx).toBeNull()
    cctp.toStellar.mockResolvedValueOnce({ hash: 'smint', stellarUnits: 99_800_000n })
    o = await refreshOnramp(ctx, o)
    expect(o).toMatchObject({ status: 'delivered', delivered_tx: 'smint', deliver_usdc: '9.98' })
  })

  it('waits, and then flags it, when Paycrest says settled but the USDC is not on Base', async () => {
    pc.onramp.mockResolvedValueOnce({ id: 'pco_2', status: 'initiated', rate: '1520', providerAccount: { institution: 'X', accountIdentifier: '1', amountToTransfer: '15200' } })
    let o = await openOrder(ctx, { profileKey: A, amountNgn: 15200, deliverTo: A })
    base.usdcBalance.mockResolvedValue(0n)
    pc.order.mockResolvedValue({ id: 'pco_2', status: 'settled' })
    o = await refreshOnramp(ctx, o)
    expect(o.status).toBe('received')
    expect(o.bridge_tx).toBeNull()
    await db.query(`update onramp_orders set updated_at = now() - interval '3 hours' where id = $1`, [o.id])
    o = await refreshOnramp(ctx, await on(o.id))
    expect(o.error).toMatch(/holds less than/)
    expect(calls.some((c) => c.startsWith('base-burn'))).toBe(false)
    base.usdcBalance.mockResolvedValue(1_000_000_000n)
    pc.order.mockReset()
  })

  it('refuses to order without a profile', async () => {
    expect(await loadProfile(ctx, B)).toBeUndefined()
    await expect(openOrder(ctx, { profileKey: B, amountNgn: 15000, deliverTo: B })).rejects.toMatchObject({ code: 'customer_not_verified' })
  })
})
