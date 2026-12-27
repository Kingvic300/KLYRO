/** "Move all to USDC" (frontend/src/lib/sweepMath.ts, btcSend.ts): the send and its fee use the whole balance and never more. */
import { describe, expect, it } from 'vitest'
import { allBut, fmtUnits } from '../../../frontend/src/lib/sweepMath'
import { planSend } from '../../../frontend/src/lib/btcSend'

describe('moving all of a coin', () => {
  it('writes base units plainly, cut and never rounded up', () => {
    expect(fmtUnits(1_234_567_890_123_456_789n, 18, 9)).toBe('1.23456789')
    expect(fmtUnits(5n, 18, 9)).toBe('0')
    expect(fmtUnits(5n, 9)).toBe('0.000000005')
    expect(fmtUnits(10n ** 24n, 18)).toBe('1000000')
    expect(fmtUnits(-5n, 7)).toBe('0')
    expect(fmtUnits(141_150_451n, 7)).toBe('14.1150451')
  })
  it('leaves under 3% of the fee behind, and always room for the fee', () => {
    for (const [have, fee] of [[31n * 10n ** 18n, 4n * 10n ** 17n], [1_148_538_896_570_576n, 6_000_000_000_000n], [2_000_000n, 10_000n], [101n, 1n]] as const) {
      const send = allBut(have, fee)
      expect(send + fee).toBeLessThanOrEqual(have)
      expect(have - send - fee).toBeLessThanOrEqual((fee * 3n) / 100n + 1n)
    }
  })
  it('comes out at nothing to send when the fee is the balance', () => {
    expect(allBut(100n, 100n)).toBeLessThanOrEqual(0n)
    expect(allBut(10n, 100n)).toBeLessThan(0n)
  })
  it('empties a Bitcoin wallet of confirmed coins, with no change', () => {
    const p = planSend([{ txid: 'a', vout: 0, value: 50_000, confirmed: true }, { txid: 'b', vout: 1, value: 30_000, confirmed: true }, { txid: 'c', vout: 0, value: 9_000, confirmed: false }], 0, 2, true)
    expect(p.change).toBe(0)
    expect(p.send + p.fee).toBe(80_000)
  })
})
