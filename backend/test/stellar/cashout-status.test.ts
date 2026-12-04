import { describe, expect, it } from 'vitest'
import { next } from '../../src/service/stellar/cashout'

const waiting = { status: 'awaiting_deposit' as const, deposit_tx: null }
const claiming = { status: 'awaiting_deposit' as const, deposit_tx: 'sending' }
const funded = { status: 'deposited' as const, deposit_tx: 'abc123' }

describe("reading Linq's cash-out status", () => {
  it('keeps an unpaid order waiting while Linq watches for the deposit', () => {
    expect(next(waiting, 'processing: wallet worker on it..')).toBeNull()
    expect(next(waiting, 'initiated')).toBeNull()
    expect(next(claiming, 'processing: wallet worker on it..')).toBeNull()
  })
  it('lets an unpaid order lapse instead of promising a refund', () => {
    expect(next(waiting, 'timeout: no deposit received')).toBe('expired')
    expect(next(waiting, 'failed')).toBe('expired')
  })
  it('follows a funded order through payout, failure and refund', () => {
    expect(next(funded, 'processing: in bank queue')).toBe('processing')
    expect(next(funded, 'disbursed')).toBe('success')
    expect(next(funded, 'failed')).toBe('refund_due')
    expect(next(funded, 'timeout: no deposit received')).toBe('refund_due')
  })
})
