/** A purchase under the bridge's minimum says how much naira is enough, never raw units. */
import { describe, expect, it } from 'vitest'
const { minNgn } = await import('../../src/service/stellar/buy')

describe('buy minimum in naira', () => {
  it('covers the bridge minimum after both fees, with room for the rate, rounded up to ₦100', () => {
    const ctx = { cfg: { STELLAR_BRIDGE_FEE_BPS: 30, BUY_BRIDGE_FEE_USDC: 0.06, STELLAR_ONRAMP_FEE_BPS: 100 } } as never
    // 3.9325065 USDC must reach the bridge; at ₦1,500 a dollar that is about ₦6,100.
    const n = minNgn(ctx, 1500, 39325065n)
    expect(n % 100).toBe(0)
    expect(n).toBeGreaterThanOrEqual(Math.ceil(((3.9325065 + 0.06) / 0.99) * 1500))
    expect(n).toBe(6200)
  })
})
