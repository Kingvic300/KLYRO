import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { issueCode, verifyCode } from './email/otp'
import { event } from './stellar/events'

export const stellarEmailStart = z.object({ email: z.string().trim().toLowerCase().email().max(254) })
export const stellarEmailVerify = z.object({ code: z.string().regex(/^\d{6}$/) })

/** A Stellar wallet's email: verified with a code, then used for security alerts. */
@Injectable()
export class StellarEmailService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private async row(address: string) {
    return (await this.ctx.db.query<{ email: string; verified_at: Date | null }>('select email, verified_at from stellar_emails where address = $1', [address])).rows[0]
  }

  async get(address: string) {
    const r = await this.row(address)
    return { email: r?.email ?? null, verified: !!r?.verified_at, verifiedAt: r?.verified_at ?? null }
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
       on conflict (address) do update set email = excluded.email, verified_at = now(), updated_at = now()`,
      [address, sentTo],
    )
    await event(this.ctx, { address, kind: 'email', title: 'Email verified', detail: { email: sentTo.replace(/^(.).*(@.*)$/, '$1•••$2') } })
    return { verified: true as const, email: sentTo }
  }

  async remove(address: string) {
    await this.ctx.db.query('delete from stellar_emails where address = $1', [address])
    return { ok: true as const }
  }
}
