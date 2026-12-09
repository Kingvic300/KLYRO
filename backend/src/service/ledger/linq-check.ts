/**
 * Reconciling the books with Linq: every order the ledger says Linq paid out (a cash-out's
 * paid_out) or paid in (a purchase's naira_in) in the last `days` is read back from Linq, which must
 * agree. Read-only: a disagreement is reported for a person, never corrected here.
 */
import type { Ctx } from '../../configuration/context'
import { cashoutOff, linq, next } from '../stellar/cashout'
import type { Discrepancy } from './ledger'

/** At most this many orders per run: Linq's host is slow to wake and this runs daily. */
const MAX = 100

export async function checkLinq(ctx: Ctx, days: number): Promise<{ checked: number; found: Discrepancy[] }> {
  const found: Discrepancy[] = []
  if (cashoutOff(ctx)) return { checked: 0, found }
  let checked = 0

  const out = await ctx.db.query(
    `select o.id, o.linq_order_id, o.status, o.deposit_tx from ledger_journals j join cashout_orders o on o.id = j.source_id
      where j.source = 'cashout' and j.step = 'paid_out' and j.created_at > now() - make_interval(days => $1) and o.linq_order_id is not null
      order by j.created_at desc limit $2`,
    [days, MAX],
  )
  for (const o of out.rows) {
    const s = await linq<{ status?: string }>(ctx, `/b2b/status?id=${encodeURIComponent(o.linq_order_id)}`).catch(() => null)
    if (!s) continue
    checked++
    if (!s.status || next(o, s.status) !== 'success')
      found.push({ kind: 'linq_disagrees', source: 'cashout', id: o.id, detail: `the books say Linq paid this out; Linq says "${s.status ?? 'nothing'}"` })
  }

  const inn = await ctx.db.query(
    `select o.id, o.linq_order_id, o.customer_ref from ledger_journals j join onramp_orders o on o.id = j.source_id
      where j.source = 'onramp' and j.step = 'naira_in' and j.created_at > now() - make_interval(days => $1) and o.linq_order_id is not null
      order by j.created_at desc limit $2`,
    [days, MAX],
  )
  for (const o of inn.rows) {
    const s = await linq<{ status?: string }>(ctx, `/b2b/onramp/status?customerRef=${encodeURIComponent(o.customer_ref)}&orderId=${encodeURIComponent(o.linq_order_id)}`).catch(() => null)
    if (!s) continue
    checked++
    if (s.status?.trim().toLowerCase() !== 'completed')
      found.push({ kind: 'linq_disagrees', source: 'onramp', id: o.id, detail: `the books say Linq took the naira and sent USDC; Linq says "${s.status ?? 'nothing'}"` })
  }
  return { checked, found }
}
