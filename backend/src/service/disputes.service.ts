/**
 * Disputes: a person says a transaction in their wallet went wrong.
 *
 * Opening one first looks for an answer Klyro already has, the way a bank app does: a payment to the
 * deposit account that was already sent back, or a bill that was already refunded, is answered at
 * once with the transaction that settled it. Everything else waits for staff in the admin inbox, and
 * their answer reaches the wallet as an activity event.
 */
import { randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { bad, notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import type { Reader } from '../decorators/params.decorator'

export const REASONS = ['not_received', 'wrong_amount', 'wrong_recipient', 'not_me', 'refund_missing', 'other'] as const
const openSchema = z.object({
  txHash: z.string().regex(/^[0-9a-f]{64}$/i, 'That is not a transaction hash.'),
  reason: z.enum(REASONS),
  details: z.string().trim().max(1000).default(''),
})
export const answerSchema = z.object({ status: z.enum(['resolved', 'declined']), answer: z.string().trim().min(3).max(1000) })

const pub = (d: Record<string, any>) => ({ id: d.id, txHash: d.tx_hash, reason: d.reason, details: d.details, status: d.status, answer: d.answer, createdAt: d.created_at, answeredAt: d.answered_at })
const trim = (a: unknown) => String(a).replace(/\.?0+$/, '')

/** An answer Klyro already has for this transaction, or null. */
async function knownAnswer(ctx: Ctx, wallet: string, hash: string): Promise<string | null> {
  const dep = (await ctx.db.query(`select amount, asset, status, forward_tx, address from stellar_deposits where tx_hash = $1 and from_address = $2 order by created_at limit 1`, [hash, wallet])).rows[0]
  if (dep?.forward_tx && dep.address === wallet) return `This payment went to Klyro's deposit address without a memo, so it was sent back to you: ${trim(dep.amount)} ${dep.asset} in transaction ${dep.forward_tx}.`
  if (dep && dep.status === 'unmatched') return null // being sent back now; staff see it if it does not land
  const bill = (await ctx.db.query(`select o.status, o.refund_tx, o.amount_usdc, o.product_name from bill_orders o join payment_requests p on p.id = o.request_id where p.paid_tx = $1 and o.address = $2 limit 1`, [hash, wallet]).catch(() => ({ rows: [] as any[] }))).rows[0]
  if (bill?.status === 'refunded' && bill.refund_tx) return `${bill.product_name} could not be delivered, so ${trim(bill.amount_usdc)} USDC was refunded to you in transaction ${bill.refund_tx}.`
  return null
}

@Injectable()
export class DisputesService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async open(wallet: string, body: Reader) {
    const ctx = this.ctx
    const i = body(openSchema)
    const hash = i.txHash.toLowerCase()
    await rateLimit(ctx.redis, `dispute:${wallet}`, 10, 86_400)
    // Only a transaction this wallet took part in.
    const mine = await ctx.db.query(
      `select 1 from stellar_events where address = $1 and tx_hash = $2
       union all select 1 from stellar_incoming where address = $1 and tx = $2
       union all select 1 from stellar_deposits where from_address = $1 and tx_hash = $2 limit 1`,
      [wallet, hash],
    )
    if (!mine.rowCount) throw notFound('That transaction is not in this wallet.')
    const answer = await knownAnswer(ctx, wallet, hash)
    const id = `dsp_${randomBytes(9).toString('base64url')}`
    const { rows } = await ctx.db
      .query(
        `insert into transaction_disputes (id, address, tx_hash, reason, details, status, answer, answered_by, answered_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8, case when $7::text is null then null else now() end) returning *`,
        [id, wallet, hash, i.reason, i.details, answer ? 'resolved' : 'open', answer, answer ? 'klyro' : null],
      )
      .catch((e: { code?: string }) => {
        if (e.code === '23505') throw bad('You already have an open dispute for this transaction.')
        throw e
      })
    return { dispute: pub(rows[0]) }
  }

  async list(wallet: string) {
    const { rows } = await this.ctx.db.query('select * from transaction_disputes where address = $1 order by created_at desc limit 50', [wallet])
    return { items: rows.map(pub) }
  }

  /** Staff answer an open dispute; the wallet sees it in its activity. */
  async answer(id: string, i: z.infer<typeof answerSchema>, staff: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query(
      `update transaction_disputes set status = $2, answer = $3, answered_by = $4, answered_at = now(), updated_at = now() where id = $1 and status = 'open' returning *`,
      [id, i.status, i.answer, staff],
    )
    const d = rows[0]
    if (!d) throw notFound('No open dispute with that id.')
    await ctx.db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status) values ($1, 'dispute', $2, $3, $4, $5)`, [
      d.address,
      i.status === 'resolved' ? 'Your dispute was resolved' : 'Your dispute was answered',
      JSON.stringify({ disputeId: d.id, answer: i.answer }),
      d.tx_hash,
      'confirmed',
    ])
    return { ok: true }
  }
}
