/** Klyro's naira fees: 0.5%, never more than the cap per order. */
import { describe, expect, it } from 'vitest'
import { cashoutFee } from '../../src/service/stellar/cashout'
import type { Ctx } from '../../src/configuration/context'

const ctx = { cfg: { STELLAR_CASHOUT_FEE_BPS: 50, STELLAR_CASHOUT_FEE_MAX_USDC: '3' } } as unknown as Ctx

describe('cash-out fee cap', () => {
  it('charges 0.5% below the cap', () => {
    expect(cashoutFee(ctx, '100')).toBe('0.5')
    expect(cashoutFee(ctx, '345')).toBe('1.725')
  })
  it('stops at 3 USDC: a ₦3M order (about 2,070 USDC) pays 3', () => {
    expect(cashoutFee(ctx, '600')).toBe('3')
    expect(cashoutFee(ctx, '2070')).toBe('3')
    expect(cashoutFee(ctx, '1000000')).toBe('3')
  })
})
