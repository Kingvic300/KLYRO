import type { BillOrder, CashoutOrder, OnrampOrder } from './stellar'

/**
 * One status vocabulary for every naira operation (buying, cashing out, bills), whatever each
 * provider calls its own states. A step is only Completed once the money has settled where it was going.
 */
export type Stage = 'pending' | 'processing' | 'completed' | 'refunded' | 'failed' | 'expired'

export const STAGE_LABEL: Record<Stage, string> = {
  pending: 'Pending',
  processing: 'Processing',
  completed: 'Completed',
  refunded: 'Refunded',
  failed: 'Failed',
  expired: 'Expired',
}

/** How far along the Pending → Processing → Completed line an operation is (0–3). */
export const progress = (s: Stage) => (s === 'pending' ? 1 : s === 'processing' ? 2 : s === 'completed' ? 3 : 0)
export const settled = (s: Stage) => s !== 'pending' && s !== 'processing'

export const onrampStage: Record<OnrampOrder['status'], Stage> = {
  awaiting_payment: 'pending',
  processing: 'processing',
  received: 'processing',
  delivered: 'completed',
  refunding: 'processing',
  refunded: 'refunded',
  failed: 'failed',
  expired: 'expired',
}

export const cashoutStage: Record<CashoutOrder['status'], Stage> = {
  awaiting_deposit: 'pending',
  converting: 'processing',
  deposited: 'processing',
  processing: 'processing',
  success: 'completed',
  refund_due: 'processing',
  refunding: 'processing',
  refunded: 'refunded',
  failed: 'failed',
  expired: 'expired',
}

export const billStage: Record<BillOrder['status'], Stage> = {
  awaiting_payment: 'pending',
  paid: 'processing',
  delivered: 'completed',
  refunded: 'refunded',
  failed: 'failed',
  expired: 'expired',
  cancelled: 'expired',
}

/** Something on the naira account changed here (an order made, a cash-out sent): lists reload. */
export const NAIRA_CHANGED = 'klyro:naira-changed'
export const nairaChanged = () => window.dispatchEvent(new Event(NAIRA_CHANGED))
