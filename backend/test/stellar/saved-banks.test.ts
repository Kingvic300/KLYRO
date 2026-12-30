/** Bank accounts kept on a device for cash-outs (frontend/src/lib/banks.ts). */
import { describe, expect, it } from 'vitest'
import { bankOf, sameName, withBank, type SavedBank } from '../../../frontend/src/lib/banks'

const b = (n: number, more: Partial<SavedBank> = {}): SavedBank => ({ id: `b${n}`, wallet: 'A', bankName: 'OPay', accountNumber: String(n).padStart(10, '0'), accountName: 'ADA OBI', usedAt: n, ...more })

describe('saved bank accounts', () => {
  it('keeps an account once, however often it is saved', () => {
    const l = withBank(withBank([], b(1)), b(1, { id: 'again', usedAt: 9 }))
    expect(l.map((x) => x.id)).toEqual(['again'])
    expect(withBank(l, b(1, { bankName: 'Kuda' }))).toHaveLength(2)
  })
  it('drops the longest unused past twelve, and never another wallet’s', () => {
    let l = [b(0, { wallet: 'B' })]
    for (let i = 1; i <= 14; i++) l = withBank(l, b(i))
    expect(l.filter((x) => x.wallet === 'A').map((x) => x.usedAt)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3])
    expect(l.filter((x) => x.wallet === 'B')).toHaveLength(1)
  })
  it('finds the bank by name, since a code can pass to another bank', () => {
    expect(bankOf(b(1), [{ code: '1', name: 'Kuda' }, { code: '2', name: 'OPay' }])).toBe('2')
    expect(bankOf(b(1), [{ code: '1', name: 'Kuda' }])).toBeUndefined()
  })
  it('takes a reordered name as the same holder, and a different one as different', () => {
    expect(sameName('OBI, ADA  Ngozi', 'Ada Ngozi Obi')).toBe(true)
    expect(sameName('ADA OBI', 'BOLA OBI')).toBe(false)
  })
})
