/** A person's own notes and tags on payments: shown under each payment like a reference, private to the wallet, on every device. */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { bad } from '../exception/errors'

const MAX_NOTES = 5000
export const notePut = z.object({
  note: z.string().trim().max(140).optional().default(''),
  tag: z
    .string()
    .trim()
    .max(24)
    .regex(/^[\p{L}\p{N} &'-]*$/u, 'A tag is letters, numbers and spaces.')
    .optional()
    .default(''),
})
const rowId = z.string().min(1).max(200)
const view = (r: Record<string, any>) => ({ id: r.row_id as string, note: (r.note as string | null) ?? '', tag: (r.tag as string | null) ?? '', updatedAt: new Date(r.updated_at).toISOString() })

@Injectable()
export class PaymentNotesService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async list(wallet: string) {
    const { rows } = await this.ctx.db.query('select * from payment_notes where address = $1 order by updated_at desc limit $2', [wallet, MAX_NOTES])
    return { items: rows.map(view) }
  }

  /** Saves the note and tag on one payment. Both empty removes it. */
  async put(wallet: string, id: string, b: z.infer<typeof notePut>) {
    const key = rowId.parse(id)
    if (!b.note && !b.tag) return this.remove(wallet, key)
    const { rows: n } = await this.ctx.db.query('select count(*)::int as n from payment_notes where address = $1', [wallet])
    const { rows } = await this.ctx.db.query(
      `insert into payment_notes (address, row_id, note, tag) select $1, $2, $3, $4 where $5 or exists (select 1 from payment_notes where address = $1 and row_id = $2)
       on conflict (address, row_id) do update set note = excluded.note, tag = excluded.tag, updated_at = now() returning *`,
      [wallet, key, b.note || null, b.tag || null, n[0].n < MAX_NOTES],
    )
    if (!rows[0]) throw bad(`You have ${MAX_NOTES} notes. Remove some to add more.`, 'too_many_notes')
    return { item: view(rows[0]) }
  }

  async remove(wallet: string, id: string) {
    await this.ctx.db.query('delete from payment_notes where address = $1 and row_id = $2', [wallet, rowId.parse(id)])
    return { removed: true }
  }
}
