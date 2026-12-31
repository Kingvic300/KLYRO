import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove() {} }) } }))
vi.mock('react-native-passkey', () => ({ Passkey: {} }))
vi.mock('expo-crypto', () => ({}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
import { historyRows } from '@/lib/history'
import { COIN_FLIGHT, introPlan, NAIRA_AT } from '@/lib/intro'
import { addUp, worthOf } from '@/lib/money'

const at = '2026-12-30T10:00:00Z'
const base = { timeline: [], incoming: [], sends: [], people: [] }
describe('history', () => {
  it('shows one row for a payment the network also reports', () => {
    const rows = historyRows({ ...base, timeline: [{ id: '1', kind: 'deposit', title: 'Deposited 5 USDC', detail: { from: 'GAAA' }, tx: 'h', status: 'confirmed', at, explorer: null }], incoming: [{ asset: 'USDC', from: 'GAAA', amount: '5.0000000', at, tx: 'h' }] })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ dir: 'in', amount: '5', asset: 'USDC' })
  })
  it('names people you have paid, and marks money sent back', () => {
    const rows = historyRows({
      ...base,
      people: [{ address: 'GBOB', name: 'bob@klyro', at: 1 }],
      paymaster: 'GKLY',
      timeline: [{ id: '1', kind: 'transfer', title: 'Sent', detail: { action: { type: 'transfer', asset: 'USDC', to: 'GBOB', amount: '3' } }, tx: 'a', status: 'confirmed', at, explorer: null }],
      incoming: [{ asset: 'USDC', from: 'GKLY', amount: '3', at, tx: 'b', why: 'refund', refundOf: 'a' }],
    })
    expect(rows.find((r) => r.tx === 'a')).toMatchObject({ name: 'bob@klyro', refund: 'sent' })
    expect(rows.find((r) => r.tx === 'b')).toMatchObject({ name: 'Klyro refund', refund: 'back' })
  })
})
it('adds up coins, and says which have no price', () => {
  const w = worthOf(addUp([{ USDC: '10', XLM: 100 }, { USDC: 5, GNOT: 7 }, null]), { stellar: { usd: 0.4 } }, 1500)
  expect(w.usd).toBeCloseTo(55)
  expect(w.ngn).toBeCloseTo(82_500)
  expect(w.unpriced).toEqual(['GNOT'])
})
it('plays the long opening once, with every coin in before the naira comes out', () => {
  const p = introPlan(true)
  expect(Math.max(...p.coins) + COIN_FLIGHT).toBeLessThanOrEqual(NAIRA_AT)
  expect(p.end).toBeLessThan(4500)
  expect(introPlan(false).end).toBeLessThan(1000)
})
