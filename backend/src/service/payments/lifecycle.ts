/** The twelve states of a payment, and which moves between them are allowed. */
export const STATES = ['INITIATED', 'PROCESSING', 'PENDING', 'UNKNOWN', 'SUCCESS', 'FAILED', 'REVERSAL_PENDING', 'REVERSED', 'REFUND_PENDING', 'REFUNDED', 'RECONCILIATION_REQUIRED', 'EXPIRED'] as const
export type State = (typeof STATES)[number]

const OPEN: State[] = ['PROCESSING', 'PENDING', 'UNKNOWN']
const AFTER_OPEN: State[] = [...OPEN, 'SUCCESS', 'FAILED', 'REVERSAL_PENDING', 'REVERSED', 'REFUND_PENDING', 'REFUNDED', 'EXPIRED', 'RECONCILIATION_REQUIRED']

/**
 * Orders are read some time after they change, so a payment may skip the states in between. What is
 * never allowed is undoing an outcome: success to failure, or money back twice.
 */
const ALLOWED: Record<State, State[]> = {
  INITIATED: AFTER_OPEN,
  PROCESSING: AFTER_OPEN,
  PENDING: AFTER_OPEN,
  UNKNOWN: AFTER_OPEN,
  SUCCESS: ['REFUND_PENDING', 'REFUNDED'],
  FAILED: ['REVERSAL_PENDING', 'REVERSED', 'REFUND_PENDING', 'REFUNDED', 'RECONCILIATION_REQUIRED'],
  // A payment that arrives late.
  EXPIRED: ['PROCESSING', 'SUCCESS', 'REVERSAL_PENDING', 'REVERSED', 'RECONCILIATION_REQUIRED'],
  REVERSAL_PENDING: ['REVERSED', 'UNKNOWN', 'RECONCILIATION_REQUIRED'],
  REFUND_PENDING: ['REFUNDED', 'UNKNOWN', 'RECONCILIATION_REQUIRED'],
  REVERSED: [],
  REFUNDED: [],
  RECONCILIATION_REQUIRED: AFTER_OPEN,
}

/** Where a payment goes when its order says `next`. A forbidden move lands in review and is flagged. */
export function transition(from: State | null, next: State): { state: State; refused: boolean } {
  if (!from || from === next || ALLOWED[from].includes(next)) return { state: next, refused: false }
  return { state: 'RECONCILIATION_REQUIRED', refused: true }
}
