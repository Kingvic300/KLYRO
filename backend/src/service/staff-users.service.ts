import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { bad, notFound } from '../exception/errors'

export const noteSchema = z.object({ note: z.string().trim().min(2).max(2000) })
export const lockSchema = z.object({ locked: z.boolean(), reason: z.string().trim().min(3).max(300) })

/** Staff notes on a wallet, locking it, and what Klyro owes. */
@Injectable()
export class StaffUsersService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async notes(address: string) {
    const [notes, lock] = await Promise.all([
      this.ctx.db.query('select id, note, author, created_at from staff_notes where address = $1 order by id desc limit 100', [address]),
      this.ctx.db.query('select reason, locked_by, locked_at from wallet_locks where address = $1', [address]),
    ])
    const l = lock.rows[0]
    return { items: notes.rows.map((n) => ({ id: String(n.id), note: n.note, author: n.author, createdAt: n.created_at })), lock: l ? { reason: l.reason, by: l.locked_by, at: l.locked_at } : null }
  }

  async addNote(address: string, note: string, author: string) {
    await this.ctx.db.query('insert into staff_notes (address, note, author) values ($1,$2,$3)', [address, note, author])
    return { ok: true }
  }

  async setLock(address: string, i: z.infer<typeof lockSchema>, author: string) {
    const db = this.ctx.db
    if (!(await db.query('select 1 from stellar_accounts where address = $1', [address])).rowCount) throw notFound('No Klyro wallet with that address.')
    if (i.locked) await db.query('insert into wallet_locks (address, reason, locked_by) values ($1,$2,$3) on conflict (address) do nothing', [address, i.reason, author])
    else if (!(await db.query('delete from wallet_locks where address = $1', [address])).rowCount) throw bad('This account is not locked.')
    await this.addNote(address, `${i.locked ? 'Locked' : 'Unlocked'} the account: ${i.reason}`, author)
    return { ok: true }
  }

  /** Money Klyro still has to deliver or give back, to set against the balances it holds. */
  async owed() {
    const one = async (sql: string) => (await this.ctx.db.query(sql)).rows[0] as { n: number; total: string; xlm?: string }
    const [purchases, refunds, deposits, fees, byAsset] = await Promise.all([
      one(`select count(*)::int as n, coalesce(sum(deliver_usdc::numeric), 0)::text as total from onramp_orders where status in ('processing', 'received')`),
      one(`select count(*)::int as n, coalesce(sum(amount_usdc::numeric), 0)::text as total from cashout_orders where status in ('refund_due', 'refunding')`),
      one(`select count(*)::int as n, coalesce(sum(amount::numeric) filter (where asset = 'USDC'), 0)::text as total, coalesce(sum(amount::numeric) filter (where asset = 'XLM'), 0)::text as xlm from stellar_deposits where status in ('unmatched', 'failed')`),
      one(`select count(*)::int as n, coalesce(sum(usdc::numeric), 0)::text as total from stellar_fees_owed where usdc::numeric > 0`),
      this.ctx.db.query(`select asset, sum(amount::numeric)::text as total from stellar_deposits where status in ('unmatched', 'failed') group by asset order by asset`),
    ])
    return { purchases, refunds, deposits, fees, byAsset: byAsset.rows as { asset: string; total: string }[] }
  }
}
