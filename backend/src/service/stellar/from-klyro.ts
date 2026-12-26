/**
 * Why Klyro's own account paid a wallet: a refund (and of which payment), dollars bought with naira, or a coin swapped on another
 * network. Read from the order that names the transaction, never guessed: a payment no order names yet has no reason.
 */
import type { Ctx } from '../../configuration/context'

export interface FromKlyro {
  why: 'refund' | 'bought' | 'swapped' | 'payout'
  /** The payment a refund gives back. */
  refundOf: string | null
}

const paid = (table: string) => `select o.refund_tx as tx, 'refund' as why, p.paid_tx as of from ${table} o left join payment_requests p on p.id = o.request_id where o.refund_tx = any($1)`

export async function reasons(ctx: Ctx, txs: string[]): Promise<Map<string, FromKlyro>> {
  if (!txs.length) return new Map()
  const { rows } = await ctx.db.query<{ tx: string; why: FromKlyro['why']; of: string | null }>(
    `${['bill_orders', 'cashout_orders', 'username_orders', 'account_activations', 'cctp_transfers'].map(paid).join(' union all ')}
     union all select o.refund_tx, 'refund', coalesce(p.paid_tx, o.deposit_tx) from bridge_orders o left join payment_requests p on p.id = o.request_id where o.refund_tx = any($1)
     union all select refund_tx, 'refund', deposit_tx from wallet_moves where refund_tx = any($1)
     union all select refund_tx, 'refund', deposit_tx from klyro_payouts where refund_tx = any($1)
     union all select o.stellar_tx, case when o.status = 'refunded' then 'refund' else 'swapped' end, case when o.status = 'refunded' then p.paid_tx end from gno_desk_orders o left join payment_requests p on p.id = o.request_id where o.stellar_tx = any($1)
     union all select delivered_tx, 'bought', null from onramp_orders where delivered_tx = any($1)
     union all select delivered_tx, 'payout', null from klyro_payouts where delivered_tx = any($1)
     union all select credit_tx, 'swapped', null from bridge_in_orders where credit_tx = any($1)
     union all select forward_tx, 'swapped', null from wallet_moves where forward_tx = any($1)`,
    [txs],
  )
  return new Map(rows.map((r) => [r.tx, { why: r.why, refundOf: r.of }]))
}
