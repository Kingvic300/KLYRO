/** A refused sequence number is recognised whatever fee comes with it, so the payment is sent again instead of refunded. */
import { expect, it } from 'vitest'
import { isBadSeq } from '../../src/service/stellar/core'

it('reads the code, not the fee', () => {
  expect(isBadSeq('AAAAAAAAMCj////7AAAAAA==')).toBe(true) // production, 2026-12-26: fee 12328
  expect(isBadSeq('AAAAAAAAAAD////7AAAAAA==')).toBe(true) // fee 0
  expect(isBadSeq('AAAAAAAAMCj////3AAAAAA==')).toBe(false) // -9, a different refusal
  expect(isBadSeq(undefined)).toBe(false)
})
