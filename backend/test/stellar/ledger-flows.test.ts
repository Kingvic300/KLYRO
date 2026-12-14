import { describe, expect, it } from 'vitest'
import { type Journal, deriveBridge, deriveBridgeIn, deriveMove, derivePayout, units } from '../../src/service/ledger/ledger'

/** Net change per account across all of an order's journals. */
const net = (js: Journal[]) => {
  const t: Record<string, bigint> = {}
  for (const p of js.flatMap((j) => j.postings)) t[p.account] = (t[p.account] ?? 0n) + p.units
  return Object.fromEntries(Object.entries(t).filter(([, v]) => v !== 0n))
}
const bridge = { id: 'b', request_id: 'r', address: 'C', asset: 'USDC', amount_in: '10', fee: '0.5', dest_chain: 'base' }

describe('books for the other flows', () => {
  it('a bridge leaves the fee with Klyro, and a refund undoes everything', () => {
    expect(net(deriveBridge({ ...bridge, status: 'success', deposit_tx: 'd' }))).toEqual({ 'user:C': -units('10.5'), 'klyro:fees': units('0.5'), 'external:bridge': units('10') })
    expect(net(deriveBridge({ ...bridge, status: 'refunded', deposit_tx: 'd', refund_tx: 'x', refund_amount: String(units('10.5')) }))).toEqual({})
    expect(net(deriveBridge({ ...bridge, status: 'refunded', deposit_tx: null, refund_tx: 'x', refund_amount: String(units('10.5')) }))).toEqual({})
    expect(deriveBridge({ ...bridge, request_id: null, status: 'success', deposit_tx: 'd' })).toEqual([])
    expect(deriveBridge({ ...bridge, status: 'deposited', deposit_tx: 'sending' })).toEqual([])
  })
  it('books receiving, moves and payouts only once money really moved', () => {
    expect(net(deriveBridgeIn({ id: 'i', address: 'C', status: 'credited', credit_tx: 'c', received_units: '100000000', fee_units: '1000000' }))).toEqual({ 'external:bridge': -100000000n, 'klyro:fees': 1000000n, 'user:C': 99000000n })
    expect(net(deriveMove({ id: 'm', wallet: 'C', status: 'success', forward_tx: 'f', amount_out: '4.9' }))).toEqual({ 'external:bridge': -units('4.9'), 'user:C': units('4.9') })
    const payout = { id: 'p', app_id: 'a', asset: 'XLM', amount: '3', to_address: 'C', deposit_tx: 'd' }
    expect(net(derivePayout({ ...payout, status: 'delivered', delivered_tx: 'z' }))).toEqual({ 'app:a': -units('3'), 'user:C': units('3') })
    expect(net(derivePayout({ ...payout, status: 'failed', refund_tx: 'r' }))).toEqual({})
    expect(derivePayout({ ...payout, status: 'delivering' })).toEqual([])
  })
})
