/** Nigerian phone numbers (offline). */
import { describe, expect, it } from 'vitest'
import { maskPhone, normalizePhone } from '../../src/service/stellar/phones'

describe('phone numbers', () => {
  it('reads the usual ways of writing a Nigerian mobile number', () => {
    for (const p of ['08031234567', '0803 123 4567', '+2348031234567', '2348031234567', '+234 (803) 123-4567', '09011112222', '07061234567'])
      expect(normalizePhone(p)).toMatch(/^\+234[789][01]\d{8}$/)
    expect(normalizePhone('0803 123 4567')).toBe('+2348031234567')
  })
  it('refuses landlines, short numbers and other countries', () => {
    for (const p of ['0803123456', '080312345678', '+447911123456', '01234567890', '08231234567', 'abc']) expect(normalizePhone(p)).toBeNull()
  })
  it('masks a number for display', () => {
    expect(maskPhone('+2348031234567')).toBe('0803•••4567')
  })
})
