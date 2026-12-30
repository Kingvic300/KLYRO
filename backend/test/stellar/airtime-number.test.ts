/** Airtime numbers: how the app reads them (frontend/src/lib/airtime.ts), and the server refusing a wrong one before any payment. */
import { describe, expect, it, vi } from 'vitest'
import { isMobile, mobile, networkOf, recentNumbers } from '../../../frontend/src/lib/airtime'

vi.mock('../../src/utils/ratelimit', () => ({ rateLimit: async () => {} }))
vi.mock('../../src/service/stellar/net', async (orig) => ({ ...(await orig<object>()), stellarNet: () => ({ name: 'testnet' }) }))
const { BillsService } = await import('../../src/service/bills.service')

describe('a typed number', () => {
  it('is the same however it is written', () => {
    for (const s of ['08031234567', '+234 803 123 4567', '2348031234567', '+234 (0)803 123 4567', '803-123-4567']) expect(mobile(s)).toBe('08031234567')
  })
  it('reads right one digit at a time', () => {
    const type = (s: string) => [...s].reduce((had, c) => mobile(had + c), '')
    expect(type('08031234567')).toBe('08031234567')
    expect(type('+2348031234567')).toBe('08031234567')
    expect(type('8031234567')).toBe('08031234567')
    expect(type('080312345678')).toBe('08031234567')
  })
  it('counts only when it is a whole mobile number', () => {
    expect(isMobile('08031234567')).toBe(true)
    for (const s of ['080312', '0803123456', '2348031234567', '01234567890', '']) expect(isMobile(s)).toBe(false)
    expect(networkOf(mobile('+2348021234567'))).toBe('Airtel')
  })
})

describe('recent numbers', () => {
  const o = (customerId: string, product = 'MTN airtime', status = 'delivered', category = 'airtime') => ({ customerId, product, status, category })
  it('offers each delivered number once, newest first, without saved ones or failures', () => {
    const l = recentNumbers([o('08031234567'), o('08021234567', 'Airtel airtime'), o('08031234567', 'Glo airtime'), o('08051234567', 'Glo airtime', 'refunded'), o('08061234567'), o('45011122233', 'Ikeja', 'delivered', 'electricity')], ['08061234567'])
    expect(l).toEqual([{ number: '08031234567', provider: 'MTN' }, { number: '08021234567', provider: 'Airtel' }])
  })
})

describe('the server', () => {
  const query = vi.fn(async () => {
    throw new Error('reached the database')
  })
  const ctx = {
    cfg: { BILLS_PROVIDER: 'linq', LINQ_API_URL: 'https://linq.test', LINQ_API_KEY: 'k', NGN_PER_USD: 1500 },
    redis: {}, db: { query, connect: query }, log: { warn() {}, info() {}, error() {} },
    fetch: async () => new Response(JSON.stringify({ rate: 1500 }), { headers: { 'content-type': 'application/json' } }),
  }
  const order = (customerId: string) => new BillsService(ctx as never).postAccountsByAddressBills('CWALLET', ((schema: { parse: (v: unknown) => unknown }) => schema.parse({ productId: 'linq-airtime:MTN', customerId, amountNgn: 500 })) as never)
  it('opens no order for a number that cannot get airtime', async () => {
    for (const n of ['080312', '2348031234567', '01234567890']) await expect(order(n)).rejects.toMatchObject({ code: 'invalid_customer' })
    expect(query).not.toHaveBeenCalled()
  })
  it('goes on with a good one', async () => {
    await expect(order('08031234567')).rejects.toThrow('reached the database')
  })
})
