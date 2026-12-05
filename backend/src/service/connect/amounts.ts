/**
 * The amounts of a payment request, named the same everywhere (API, webhook, SDK):
 *
 *   requestedAmount  what the app asked for (null: any amount)
 *   paidAmount       what the payer paid in total
 *   fee              Klyro's fee taken in the payment ("0" when charged to the developer balance instead)
 *   receivedAmount   what reached `to` (= paidAmount - fee)
 *
 * feePaidBy 'merchant': the payer pays the amount and the app receives it less the fee.
 * feePaidBy 'payer':    the payer pays the amount plus the fee and the app receives the amount.
 */
import { fromUnits, toUnits } from '../stellar/actions'
import { PRICING } from './connect'

export type FeePaidBy = 'merchant' | 'payer'

/** Klyro's fee on `amount`, rounded down to the token's smallest unit. */
export const feeOn = (amount: string) => fromUnits((toUnits(amount) * BigInt(PRICING.paymentFeeBps)) / 10_000n)
export const hasFee = (amount: string) => toUnits(feeOn(amount)) > 0n

/** From what the payer sent the app (`transfer`) and the fee taken alongside it, the four amounts. */
export function settle(mode: FeePaidBy, transfer: string, fee: string | null) {
  const f = fee && toUnits(fee) > 0n ? toUnits(fee) : 0n
  const t = toUnits(transfer)
  // Either way the payer sent the app's transfer and the fee: under 'merchant' the transfer is the
  // requested amount less the fee, under 'payer' it's the whole requested amount.
  void mode
  const paid = t + f
  return { paidAmount: fromUnits(paid), fee: fromUnits(f), receivedAmount: fromUnits(t) }
}

export const requestStatus = (p: Record<string, any>) => (p.status === 'open' && p.expires_at && p.expires_at < new Date() ? 'expired' : p.status) as string

/** A payment request as apps see it. `amount` and `klyroFee` are kept for apps written before 2026-12-05. */
export function publicRequest(p: Record<string, any>) {
  const paid = !!p.paid_tx
  const paidAmount = paid ? ((p.paid_amount as string | null) ?? (p.amount as string | null)) : null
  const fee = paid ? ((p.klyro_fee as string | null) ?? '0') : null
  const receivedAmount = paidAmount && fee !== null ? fromUnits(toUnits(paidAmount) - toUnits(fee)) : null
  return {
    id: p.id as string,
    to: p.to_address as string,
    asset: p.asset as string,
    requestedAmount: (p.amount as string | null) ?? null,
    paidAmount,
    fee,
    receivedAmount,
    feePaidBy: (p.fee_paid_by ?? 'merchant') as FeePaidBy,
    refundedAmount: (p.refunded_amount as string | null) ?? '0',
    memo: (p.memo as string | null) ?? null,
    metadata: p.metadata ?? null,
    status: requestStatus(p),
    expiresAt: p.expires_at ?? null,
    paidTx: (p.paid_tx as string | null) ?? null,
    paidBy: (p.paid_by as string | null) ?? null,
    paidAt: p.paid_at ?? null,
    createdAt: p.created_at ?? null,
    /** @deprecated since 2026-12-05: use requestedAmount. */
    amount: (p.amount as string | null) ?? null,
    /** @deprecated since 2026-12-05: use fee. */
    klyroFee: fee,
  }
}

/** The payment.confirmed / payment.refunded webhook body. `amount` and `received` kept for older apps. */
export function webhookRequest(p: Record<string, any>, network: string) {
  const r = publicRequest(p)
  return {
    requestId: r.id,
    network,
    to: r.to,
    from: r.paidBy,
    asset: r.asset,
    requestedAmount: r.requestedAmount,
    paidAmount: r.paidAmount,
    fee: r.fee,
    receivedAmount: r.receivedAmount,
    feePaidBy: r.feePaidBy,
    refundedAmount: r.refundedAmount,
    memo: r.memo,
    metadata: r.metadata,
    status: r.status,
    tx: r.paidTx,
    paidAt: r.paidAt,
    /** @deprecated since 2026-12-05: use paidAmount. */
    amount: r.paidAmount,
    /** @deprecated since 2026-12-05: use receivedAmount. */
    received: r.receivedAmount,
  }
}
