/** Naira typed in the app becomes the coin that is sent: never more than was typed, and exact when it divides evenly. */
import { expect, it } from 'vitest'
import { nairaOf, toCoin, toTransfer } from '../../../frontend/src/lib/amount'

it('turns naira into the coin, rounded down', () => {
  expect(toCoin('7500', 1500, 'USDC')).toBe('5')
  expect(toCoin('3000', 1500, 'USDC')).toBe('2')
  expect(toCoin('5000', 1500, 'USDC')).toBe('3.33')
  for (const [per, coin] of [[1532.77, 'USDC'], [612.4, 'XLM'], [8_100, 'INJ'], [4_600_000, 'ETH'], [140_000_000, 'BTC'], [45, 'MON'], [3, 'GNOT']] as const)
    for (const n of [150, 999, 5_000, 123_457, 9_999_999]) {
      const c = toCoin(String(n), per, coin)
      expect(Number(c) * per, `${n} ${coin}`).toBeLessThanOrEqual(n + 0.01)
      expect(n - Number(c) * per).toBeLessThan(25)
      expect(c).toMatch(/^(\d+(\.\d{1,8})?)?$/)
    }
})
it('gives nothing for nothing, and never a number like 1e-7', () => {
  for (const n of ['', '0', '.', 'abc', '-5']) expect(toCoin(n, 1500, 'USDC')).toBe('')
  expect(toCoin('1', 1500, 'USDC')).toBe('')
  expect(toCoin('10', 140_000_000, 'BTC')).toBe('')
  expect(toCoin('100', 140_000_000, 'BTC')).toBe('0.0000007')
  expect(toCoin('100', 0, 'USDC')).toBe('')
})
it('shows a coin amount in naira', () => {
  expect(nairaOf('5', 1500)).toBe('7500')
  expect(nairaOf('0.001', 1500)).toBe('1.50')
  expect(nairaOf('', 1500)).toBe('')
})

it('the bank transfer, with the naira partner’s fee, is what past orders really asked for', () => {
  const orders: [number, number, number][] = [[0.64, 1544.78, 1079], [0.65, 1519.66, 1078], [1, 1524.8, 1621], [1.24, 1528.71, 1995], [1.31, 1523.79, 2097], [1.64, 1518.46, 2596], [2.1, 1520.17, 3305], [3.51, 1537.56, 5531], [5.13, 1519.68, 7954]]
  for (const [usdc, rate, ngn] of orders) expect(toTransfer(usdc, rate, { ngn: 80, bps: 100 })).toBe(ngn)
})
