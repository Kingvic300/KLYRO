/** Compliance alerts as staff work them, the sanctions lists, and records of closed accounts. Owner and Compliance roles only. */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { audit } from '../data/audit'
import { tx } from '../data/db'
import { ApiError, bad, notFound, unauthorized } from '../exception/errors'
import { staffOf } from './admin/admin'
import { PERMISSIONS } from './admin/roles'
import { LISTS, listStates, paste } from './aml/lists'
import { rescreen } from './aml/screen'
import { decryptSecret } from './stellar/secrets'

const why = z.string().trim().min(10, 'Say why, in at least 10 characters.').max(4000)
export const alertsQuery = z.object({ status: z.enum(['waiting', 'cleared', 'reported']).default('waiting'), offset: z.coerce.number().int().min(0).default(0) })
export const decideSchema = z.object({ status: z.enum(['review', 'cleared', 'reported']), note: why, reference: z.string().trim().min(3).max(100).optional() })
export const pasteSchema = z.object({ text: z.string().min(3).max(500_000) })
export const closedQuery = z.object({ address: z.string().trim().min(10).max(120) })
export const openSchema = z.object({ reason: why })

@Injectable()
export class AmlService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** The signed-in compliance person. Checked in every route here, as well as by the staff guard. */
  async staff(authorization: string | undefined) {
    const who = await staffOf(this.ctx, authorization)
    if (!who) throw unauthorized('Staff only.')
    if (!PERMISSIONS[who.role].includes('aml')) throw new ApiError(403, 'forbidden', `Your role (${who.role}) cannot do this.`)
    return who.email
  }

  private async log(staff: string, action: string, target: string) {
    // The audit log can be read by every role, so it says who opened what and never why or about whom.
    await audit(this.ctx.db, { actor: `staff:${staff}`, action, target })
  }

  async list(q: z.infer<typeof alertsQuery>) {
    const where = q.status === 'waiting' ? `status in ('open', 'review')` : `status = '${q.status}'`
    const [items, counts, lists] = await Promise.all([
      this.ctx.db.query(`select id, kind, status, blocks, address, app_id, customer_ref, summary, due_at, created_at, closed_at, closed_by from aml_alerts where ${where} order by ${q.status === 'waiting' ? 'blocks desc, due_at' : 'closed_at desc'} limit 50 offset $1`, [q.offset]),
      this.ctx.db.query(`select count(*) filter (where status in ('open', 'review'))::int as waiting, count(*) filter (where status = 'cleared')::int as cleared, count(*) filter (where status = 'reported')::int as reported from aml_alerts`),
      listStates(this.ctx),
    ])
    return { on: this.ctx.cfg.SANCTIONS_SCREENING, items: items.rows, counts: counts.rows[0], lists }
  }

  private async alert(id: string) {
    const a = (await this.ctx.db.query('select * from aml_alerts where id = $1', [id])).rows[0]
    if (!a) throw notFound('No such alert.')
    return a as Record<string, any>
  }

  async get(id: string, staff: string) {
    const a = await this.alert(id)
    const q = async (sql: string, args: unknown[]) => (await this.ctx.db.query(sql, args)).rows as Record<string, any>[]
    const key = a.detail?.accountKey as string | undefined
    // The orders of the person, of the app's customer, or those that paid the shared bank account.
    const whose = (side: 'out' | 'in') => (key ? (side === 'out' ? 'account_key = $1 and $2::text is null and $3::text is null' : 'false and $1 = $2 and $2 = $3') : a.app_id ? 'app_id = $1 and app_customer_ref is not distinct from $2 and $3::text is null' : 'address = $1 and app_id is null and $2::text is null and $3::text is null')
    const args = key ? [key, null, null] : a.app_id ? [a.app_id, a.customer_ref, null] : [a.address, null, null]
    const some = !!(key || a.app_id || a.address)
    const [notes, people, out, into, others, closed] = await Promise.all([
      q('select note, author, created_at from aml_notes where subject = $1 order by id', [id]),
      a.app_id
        ? q('select first_name, last_name, email, phone, verified_at from connect_naira_customers where app_id = $1 and customer_ref = $2', [a.app_id, a.customer_ref])
        : q('select first_name, last_name, email, phone, verified_at, bank_name, account_last4, bank_account_name from linq_customers where address = $1', [a.address]),
      some ? q(`select id, amount_ngn, amount_usdc, status, bank_name, account_last4, account_name, created_at from cashout_orders where ${whose('out')} order by created_at desc limit 50`, args) : [],
      some && !key ? q(`select id, amount_ngn, amount_usdc, status, created_at from onramp_orders where ${whose('in')} order by created_at desc limit 50`, args) : [],
      a.address ? q('select id, kind, status, summary, created_at from aml_alerts where address = $1 and id <> $2 order by created_at desc limit 20', [a.address, id]) : [],
      a.address ? q('select id, closed_at from closed_accounts where address = $1', [a.address]) : [],
    ])
    await this.log(staff, 'compliance alert opened', id)
    const { dedupe: _d, ...alert } = a
    return { alert, person: people[0] ?? null, cashouts: out, purchases: into, notes, others, closed, draft: draft(a, people[0], out, into) }
  }

  async note(id: string, text: string, staff: string) {
    await this.alert(id)
    await this.ctx.db.query('insert into aml_notes (subject, note, author) values ($1,$2,$3)', [id, text, staff])
    return { ok: true }
  }

  async decide(id: string, i: z.infer<typeof decideSchema>, staff: string) {
    const a = await this.alert(id)
    if (i.status === 'reported' && !i.reference) throw bad('Add the reference the NFIU gave you when you filed it.')
    if (i.status === a.status) throw bad(`This alert is already ${a.status}.`)
    const done = i.status !== 'review'
    await tx(this.ctx.db, async (c) => {
      await c.query(
        `update aml_alerts set status = $2, report_ref = coalesce($3, report_ref), closed_by = $4, closed_at = case when $5 then now() end, updated_at = now() where id = $1`,
        [id, i.status, i.status === 'reported' ? i.reference : null, done ? staff : null, done],
      )
      await c.query('insert into aml_notes (subject, note, author) values ($1,$2,$3)', [id, `${i.status === 'review' ? 'In review' : i.status === 'cleared' ? 'Cleared' : `Reported, ${i.reference}`}: ${i.note}`, staff])
    })
    await this.log(staff, `compliance alert ${i.status}`, id)
    return { ok: true }
  }

  async pasteList(text: string, staff: string) {
    const entries = await paste(this.ctx, text, staff)
    await this.log(staff, 'sanctions list pasted', LISTS.ng)
    const r = this.ctx.cfg.SANCTIONS_SCREENING ? await rescreen(this.ctx).catch(() => null) : null
    return { entries, people: r?.people ?? 0 }
  }

  async closed(address: string) {
    return { items: (await this.ctx.db.query('select id, address, closed_at, delete_after from closed_accounts where address = $1 order by closed_at desc', [address])).rows }
  }

  async openClosed(id: string, reason: string, staff: string) {
    const r = (await this.ctx.db.query('select * from closed_accounts where id = $1', [id])).rows[0]
    if (!r) throw notFound('No such record.')
    await this.ctx.db.query('insert into aml_notes (subject, note, author) values ($1,$2,$3)', [id, `Opened: ${reason}`, staff])
    await this.log(staff, 'closed account record opened', id)
    const rec = JSON.parse(decryptSecret(this.ctx, r.record as string)) as Record<string, any>
    // The one-way NIN code is for matching by the server, not for people.
    if (rec.nin) delete rec.nin.nin_hash
    return { address: r.address, closedAt: r.closed_at, deleteAfter: r.delete_after, record: rec }
  }
}

/** The facts of an alert in plain text, to copy into the NFIU's goAML form. Filing is done there, by a person. */
function draft(a: Record<string, any>, p: Record<string, any> | undefined, out: Record<string, any>[], into: Record<string, any>[]) {
  const line = (o: Record<string, any>, what: string) => `${new Date(o.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC  ${what}  NGN ${o.amount_ngn}  USDC ${o.amount_usdc}  ${o.status}${o.bank_name ? `  to ${o.account_name}, ${o.bank_name} ending ${o.account_last4}` : ''}  ${o.id}`
  return [
    `Alert ${a.id}, opened ${new Date(a.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    `What was noticed: ${a.summary}`,
    '',
    p ? `Name: ${p.first_name} ${p.last_name}\nPhone: ${p.phone}\nEmail: ${p.email}\nNIN checked: ${p.verified_at ? new Date(p.verified_at).toISOString().slice(0, 10) : 'no'}` : 'Name: not known. No identity check was done.',
    a.address ? `Klyro account (Stellar): ${a.address}` : a.app_id ? `Customer ${a.customer_ref ?? '(not named)'} of app ${a.app_id}` : '',
    '',
    'Orders, newest first (up to 50 of each kind):',
    ...out.map((o) => line(o, 'cash-out')),
    ...into.map((o) => line(o, 'purchase')),
    '',
    'Why it is suspicious: (write this yourself)',
  ].join('\n')
}
