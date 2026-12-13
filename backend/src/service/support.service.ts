/** Support: a person writes to Klyro from their wallet, staff answer from Admin. */
import { randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { bad, notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import type { Reader } from '../decorators/params.decorator'
import { pushTo } from './stellar/push'

const body = z.string().trim().min(2, 'Write a message first.').max(2000)
const openSchema = z.object({ subject: z.string().trim().min(3, 'Give it a short subject.').max(120), message: body })
export const replySchema = z.object({ message: body })
export const closeSchema = z.object({ closed: z.boolean() })

const thread = (t: Record<string, any>) => ({ id: t.id, subject: t.subject, status: t.status, lastFrom: t.last_from, createdAt: t.created_at, updatedAt: t.updated_at })

@Injectable()
export class SupportService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private async find(id: string, wallet?: string) {
    const { rows } = await this.ctx.db.query(`select * from support_threads where id = $1${wallet ? ' and address = $2' : ''}`, wallet ? [id, wallet] : [id])
    if (!rows[0]) throw notFound('No such conversation.')
    return rows[0] as Record<string, any>
  }

  private async messages(id: string) {
    const { rows } = await this.ctx.db.query('select id::text, from_staff, author, body, created_at from support_messages where thread_id = $1 order by id', [id])
    return rows.map((m) => ({ id: m.id as string, fromStaff: m.from_staff as boolean, author: m.author as string, body: m.body as string, at: m.created_at as string }))
  }

  private async add(id: string, staff: boolean, author: string, text: string) {
    await this.ctx.db.query('insert into support_messages (thread_id, from_staff, author, body) values ($1,$2,$3,$4)', [id, staff, author, text])
    await this.ctx.db.query(`update support_threads set status = 'open', last_from = $2, updated_at = now() where id = $1`, [id, staff ? 'staff' : 'user'])
  }

  async list(wallet: string) {
    const { rows } = await this.ctx.db.query('select * from support_threads where address = $1 order by updated_at desc limit 50', [wallet])
    return { items: rows.map(thread) }
  }

  /** The person's view: staff are "Klyro", never a staff member's email. */
  async read(wallet: string, id: string) {
    const t = await this.find(id, wallet)
    return { thread: thread(t), messages: (await this.messages(id)).map((m) => ({ ...m, author: m.fromStaff ? 'Klyro' : 'You' })) }
  }

  async open(wallet: string, read: Reader) {
    const i = read(openSchema)
    await rateLimit(this.ctx.redis, `support:open:${wallet}`, 5, 86_400)
    const id = `sup_${randomBytes(9).toString('base64url')}`
    await this.ctx.db.query('insert into support_threads (id, address, subject) values ($1,$2,$3)', [id, wallet, i.subject])
    await this.add(id, false, wallet, i.message)
    return this.read(wallet, id)
  }

  async write(wallet: string, id: string, read: Reader) {
    const i = read(replySchema)
    await this.find(id, wallet)
    await rateLimit(this.ctx.redis, `support:write:${wallet}`, 60, 86_400)
    await this.add(id, false, wallet, i.message)
    return this.read(wallet, id)
  }

  async staffRead(id: string) {
    const t = await this.find(id)
    return { thread: { ...thread(t), address: t.address as string }, messages: await this.messages(id) }
  }

  async reply(id: string, message: string, staff: string) {
    const t = await this.find(id)
    await this.add(id, true, staff, message)
    await this.ctx.db.query(`insert into stellar_events (address, kind, title, detail, status) values ($1, 'support', 'Klyro support replied', $2, 'confirmed')`, [t.address, JSON.stringify({ threadId: id })])
    await pushTo(this.ctx, t.address, { title: 'Klyro support replied', body: t.subject, url: `/app/support?thread=${id}`, tag: `support-${id}`, ttl: 86_400 }).catch(() => {})
    return { ok: true }
  }

  async close(id: string, closed: boolean) {
    const t = await this.find(id)
    if ((t.status === 'closed') === closed) throw bad(closed ? 'Already closed.' : 'Already open.')
    await this.ctx.db.query('update support_threads set status = $2, updated_at = now() where id = $1', [id, closed ? 'closed' : 'open'])
    return { ok: true }
  }
}
