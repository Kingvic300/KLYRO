import { describe, expect, it } from 'vitest'
import { feeOn, publicRequest, webhookRequest } from '../../src/service/connect/amounts'

const base = { id: 'r1', to_address: 'GTO', asset: 'USDC', amount: '10', status: 'paid', paid_tx: 'tx', paid_by: 'CPAYER', paid_at: new Date(0), memo: 'Order 1', metadata: { o: 1 } }

describe('payment request amounts', () => {
  it('rounds the 0.5% fee down to 7 decimals', () => {
    expect(feeOn('10')).toBe('0.05')
    expect(feeOn('0.0000001')).toBe('0')
    expect(feeOn('0.15')).toBe('0.00075')
  })
  it('merchant pays: the app receives the amount less the fee', () => {
    expect(publicRequest({ ...base, fee_paid_by: 'merchant', paid_amount: '10', klyro_fee: '0.05' })).toMatchObject({ requestedAmount: '10', paidAmount: '10', fee: '0.05', receivedAmount: '9.95', amount: '10', klyroFee: '0.05' })
  })
  it('payer pays: the payer pays the amount plus the fee, the app receives the amount', () => {
    const w = webhookRequest({ ...base, fee_paid_by: 'payer', paid_amount: '10.05', klyro_fee: '0.05' }, 'mainnet')
    expect(w).toMatchObject({ requestedAmount: '10', paidAmount: '10.05', fee: '0.05', receivedAmount: '10', feePaidBy: 'payer', metadata: { o: 1 }, memo: 'Order 1', amount: '10.05', received: '10' })
  })
  it('fee charged to the balance: nothing taken, the app receives what was paid', () => {
    expect(publicRequest({ ...base, paid_amount: '10', klyro_fee: null })).toMatchObject({ paidAmount: '10', fee: '0', receivedAmount: '10' })
  })
  it('unpaid: no paid amounts yet', () => {
    expect(publicRequest({ ...base, status: 'open', paid_tx: null, paid_amount: null })).toMatchObject({ paidAmount: null, fee: null, receivedAmount: null, requestedAmount: '10' })
  })
})
