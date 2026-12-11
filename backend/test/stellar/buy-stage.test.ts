/**
 * service/stellar/buy.ts: one status for a naira purchase of any token, from the naira order and its
 * bridge. Completed only once the destination chain has confirmed arrival (dest_verified_at).
 */
import { describe, expect, it } from 'vitest'
import { buyStage, publicBuy } from '../../src/service/stellar/buy'

const order = (o: Record<string, unknown> = {}) => ({ id: 'onr_1', address: 'CA', status: 'delivered', dest_asset: 'nep141:sui.omft.near', dest_chain: 'sui', dest_symbol: 'SUI', dest_recipient: '0xabc', deliver_usdc: '9.97', amount_ngn: '15000', delivered_tx: 'h', ...o })
const bridge = (b: Record<string, unknown> = {}) => ({ id: 'brg_1', status: 'processing', amount_out: '17000000000', dest_decimals: 9, dest_tx: null, dest_verified_at: null, ...b })

describe('buyStage', () => {
  it('follows the naira order until the USDC is handed on', () => {
    expect(buyStage(order({ status: 'awaiting_payment' }), null)).toBe('AWAITING_DEPOSIT')
    expect(buyStage(order({ status: 'processing' }), null)).toBe('PROCESSING')
    expect(buyStage(order({ status: 'received', delivered_tx: null }), null)).toBe('PROCESSING')
    expect(buyStage(order({ status: 'delivered', delivered_tx: 'bridging' }), null)).toBe('PROCESSING')
    expect(buyStage(order({ status: 'expired' }), null)).toBe('FAILED')
    expect(buyStage(order({ status: 'refunded' }), null)).toBe('REFUNDED')
  })

  it('settles while bridging, and completes only when arrival is verified on the destination chain', () => {
    expect(buyStage(order(), bridge())).toBe('SETTLING')
    expect(buyStage(order(), bridge({ status: 'success', dest_tx: 'D' }))).toBe('SETTLING')
    expect(buyStage(order(), bridge({ status: 'success', dest_tx: 'D', dest_verified_at: new Date() }))).toBe('COMPLETED')
    expect(buyStage(order(), bridge({ status: 'refunded' }))).toBe('REFUNDED')
    expect(buyStage(order(), bridge({ status: 'failed' }))).toBe('FAILED')
  })

  it('a dollar purchase on Stellar completes on delivery', () => {
    expect(buyStage(order({ dest_asset: null }), null)).toBe('COMPLETED')
    expect(publicBuy(order({ dest_asset: null }), null).to).toMatchObject({ chain: 'stellar', symbol: 'USDC' })
  })

  it('shows what arrives in the token, not in base units', () => {
    expect(publicBuy(order(), bridge()).expectedOut).toBe('17')
  })
})
