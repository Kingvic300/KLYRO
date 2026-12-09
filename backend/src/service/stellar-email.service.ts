import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { issueCode, verifyCode } from './email/otp'
import { event } from './stellar/events'
import { bad } from '../exception/errors'

export const stellarEmailStart = z.object({ email: z.string().trim().toLowerCase().email().max(254) })
export const stellarEmailVerify = z.object({ code: z.string().regex(/^\d{6}$/) })
export const stellarEmailReceipts = z.object({ on: z.boolean() })

/** A Stellar wallet's email: verified with a code, then used for security alerts and receipts for money received. */
@Injectable()
export class StellarEmailService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private async row(address: string) {
    return (await this.ctx.db.query<{ email: string; verified_at: Date | null; receipts: boolean }>('select email, verified_at, receipts from stellar_emails where address = $1', [address])).rows[0]
  }

  async get(address: string) {
    const r = await this.row(address)
    return { email: r?.email ?? null, verified: !!r?.verified_at, verifiedAt: r?.verified_at ?? null, receipts: r ? r.receipts : true }
  }

  async start(address: string, b: z.infer<typeof stellarEmailStart>) {
    await issueCode(this.ctx, { stellar: address, address: b.email, purpose: 'verify_email' })
    // Remember the address unverified, so the app shows it while the code is on its way.
    await this.ctx.db.query(
      `insert into stellar_emails (address, email) values ($1, $2)
       on conflict (address) do update set email = excluded.email, verified_at = case when stellar_emails.email = excluded.email then stellar_emails.verified_at else null end, updated_at = now()`,
      [address, b.email],
    )
    return { sent: true as const, to: b.email }
  }

  async verify(address: string, b: z.infer<typeof stellarEmailVerify>) {
    const sentTo = await verifyCode(this.ctx, { stellar: address, purpose: 'verify_email', code: b.code })
    await this.ctx.db.query(
      `insert into stellar_emails (address, email, verified_at) values ($1, $2, now())
       on conflict (address) do update set email = excluded.email, verified_at = now(), receipts_since = now(), updated_at = now()`,
      [address, sentTo],
    )
    await event(this.ctx, { address, kind: 'email', title: 'Email verified', detail: { email: sentTo.replace(/^(.).*(@.*)$/, '$1•••$2') } })
    return { verified: true as const, email: sentTo }
  }

  /** Receipts on or off. Turning them on mails only payments from now, never the backlog. */
  async receipts(address: string, b: z.infer<typeof stellarEmailReceipts>) {
    const { rowCount } = await this.ctx.db.query(
      `update stellar_emails set receipts = $2, receipts_since = case when $2 and not receipts then now() else receipts_since end, updated_at = now() where address = $1`,
      [address, b.on],
    )
    if (!rowCount) throw bad('Add and verify an email first.')
    return { receipts: b.on }
  }

  async remove(address: string) {
    await this.ctx.db.query('delete from stellar_emails where address = $1', [address])
    return { ok: true as const }
  }
}
