import { describe, expect, it } from 'vitest'
import { billCost, buyEstimate, cashoutFee, fromUnits, maxCashout, maxSpend, nairaToCoin, safeUnits, toTransfer, units, unshownFees } from '@/lib/amounts'
import { toTransfer as webTransfer } from '@klyro/web/amount'
import { birthDate, typedDate } from '@/lib/dates'
import { dayLabel, exact, naira, ngn, num, typed, typedAmount } from '@/lib/format'

describe('amounts', () => {
  it('turns decimals into base units and back without floats', () => {
    expect(units('0.0000001')).toBe(1n)
    expect(units('9007199254740993.1234567')).toBe(90071992547409931234567n)
    expect(fromUnits(90071992547409931234567n)).toBe('9007199254740993.1234567')
    expect(fromUnits(10_000_000n)).toBe('1')
    expect(() => units('1.12345678')).toThrow()
    expect(safeUnits('')).toBe(0n)
    expect(safeUnits('1.')).toBe(10_000_000n)
  })
  it('never turns typed naira into more coin than it is worth', () => {
    for (const [n, rate] of [['20000', 1534.27], ['1', 1500], ['99999.99', 1499.99]] as const) {
      const c = nairaToCoin(n, rate, 'USDC')
      expect(Number(c || 0) * rate).toBeLessThanOrEqual(Number(n))
    }
    expect(nairaToCoin('1500', 1500, 'USDC')).toBe('1')
    expect(nairaToCoin('150000', 1500, 'USDC')).toBe('100')
    expect(nairaToCoin('500', null, 'USDC')).toBe('')
  })
  it('keeps the fee back from Max, and never goes below zero', () => {
    expect(maxSpend('10', 'USDC')).toBe('9.95')
    expect(maxSpend('0.01', 'USDC')).toBe('0')
    expect(maxSpend(undefined, 'XLM')).toBe('0')
  })
  it('offers a cash-out the balance really covers', () => {
    const o = { feeBps: 50, feeMinUsdc: 0.02, rate: 1530 }
    for (const bal of [0, 0.05, 1, 12.34, 500]) {
      const m = maxCashout(bal, o)
      const usdc = m / o.rate
      if (m) expect(usdc + cashoutFee(usdc, o)).toBeLessThanOrEqual(bal)
      expect(m % 100).toBe(0)
    }
  })
  it('asks for the same bank transfer as the web app', () => {
    const o = { rate: 1541.5, partnerFee: { ngn: 80, bps: 100 } }
    for (const n of [1000, 5000, 20_000, 123_456]) expect(toTransfer(n, o)).toBe(webTransfer(Math.floor((n / o.rate) * 100) / 100, o.rate, o.partnerFee))
    expect(toTransfer(0, o)).toBeNull()
    expect(buyEstimate(15_415, { rate: 1541.5, feeBps: 20 })!.get).toBeCloseTo(9.98)
  })
  it('finds a fee the summary left out', () => {
    const f = (amount: string, asset = 'USDC') => ({ asset, amount })
    expect(unshownFees([f('0.01'), f('0.02')], [f('0.03')])).toEqual([])
    expect(unshownFees([f('0.05')], [f('0.03')])).toEqual([f('0.02')])
    expect(unshownFees([f('0.05', 'XLM')], [f('0.05')])).toEqual([f('0.05', 'XLM')])
  })
  it('rounds a bill up to a cent', () => {
    expect(billCost(100, 1500)).toBe('0.07')
    expect(billCost(0, 1500)).toBe('')
  })
})

describe('text', () => {
  it('writes money', () => {
    expect(ngn(1234567.5)).toBe('₦1,234,567.50')
    expect(naira('20000')).toBe('₦20,000')
    expect(num(-0.001)).toBe('0')
    expect(exact('-1234.5000000')).toBe('−1,234.5')
    expect(exact('0.0000001')).toBe('0.0000001')
  })
  it('keeps typing sane', () => {
    expect(typedAmount('1,5', 2)).toBe('1.5')
    expect(typedAmount('007.129', 2)).toBe('7.12')
    expect(typedAmount('1.2.3', 2)).toBe('1.23')
    expect(typed('12345.')).toBe('12,345.')
  })
  it('names days', () => {
    const now = new Date(2026, 11, 31, 9).getTime()
    expect(dayLabel(new Date(2026, 11, 31, 1).getTime(), now)).toBe('Today')
    expect(dayLabel(new Date(2026, 11, 30, 23).getTime(), now)).toBe('Yesterday')
    expect(dayLabel(new Date(2025, 0, 2).getTime(), now)).toBe('2 January 2025')
  })
  it('takes only a real birth date of an adult', () => {
    const now = new Date('2026-12-31T00:00:00Z')
    expect(typedDate('05111998')).toBe('05/11/1998')
    expect(birthDate('05/11/1998', now)).toEqual({ ok: true, iso: '1998-11-05' })
    expect(birthDate('31/02/1998', now).ok).toBe(false)
    expect(birthDate('01/01/2009', now).ok).toBe(false)
    expect(birthDate('31/12/2008', now).ok).toBe(true)
  })
})
