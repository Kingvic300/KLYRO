import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { audit } from '../data/audit'
import { bad, notFound } from '../exception/errors'

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const triageSchema = z.object({ assignee: z.string().email().max(200).nullable().optional(), priority: z.enum(PRIORITIES).optional() })
export const caseNoteSchema = z.object({ note: z.string().trim().min(2).max(2000) })

/** A dispute worked as a case. Notes here are for staff only; the answer is what the person reads. */
@Injectable()
export class CasesService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private async dispute(id: string) {
    const d = (await this.ctx.db.query('select * from transaction_disputes where id = $1', [id])).rows[0]
    if (!d) throw notFound('No such dispute.')
    return d
  }

  async get(id: string) {
    const d = await this.dispute(id)
    const q = async (sql: string, args: unknown[]) => (await this.ctx.db.query(sql, args)).rows
    const [notes, history, staff, others] = await Promise.all([
      q('select id::text, note, author, created_at from dispute_notes where dispute_id = $1 order by id', [id]),
      q('select title, status, tx_hash, at from stellar_events where address = $1 order by id desc limit 15', [d.address]),
      q('select email from staff_emails order by email', []),
      q('select id, status, reason, created_at from transaction_disputes where address = $1 and id <> $2 order by created_at desc limit 10', [d.address, id]),
    ])
    const fixed = this.ctx.cfg.STAFF_EMAILS.map((e) => e.trim().toLowerCase())
    return { dispute: d, notes, history, others, staff: [...new Set([...fixed, ...staff.map((s) => s.email as string)])] }
  }

  async note(id: string, note: string, author: string) {
    await this.dispute(id)
    await this.ctx.db.query('insert into dispute_notes (dispute_id, note, author) values ($1,$2,$3)', [id, note, author])
    return { ok: true }
  }

  async triage(id: string, i: z.infer<typeof triageSchema>, staff: string) {
    if (i.assignee === undefined && !i.priority) throw bad('Nothing to change.')
    const before = await this.dispute(id)
    const assignee = i.assignee === undefined ? before.assignee : i.assignee
    const priority = i.priority ?? before.priority
    await this.ctx.db.query('update transaction_disputes set assignee = $2, priority = $3, updated_at = now() where id = $1', [id, assignee, priority])
    await audit(this.ctx.db, { actor: `staff:${staff}`, action: 'dispute triage', target: id, detail: { before: { assignee: before.assignee, priority: before.priority }, after: { assignee, priority } } })
    return { ok: true }
  }
}
