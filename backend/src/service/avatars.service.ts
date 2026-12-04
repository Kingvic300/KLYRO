import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'

const stellarAddress = z.string().regex(/^[GC][A-Z2-7]{55}$/)
/** Up to 50 addresses, comma separated. */
export const avatarsQuery = z.object({ addresses: z.string().max(57 * 50).transform((s) => [...new Set(s.split(',').filter(Boolean))]).pipe(z.array(stellarAddress).min(1).max(50)) })
/** 0 goes back to the default face. */
export const avatarBody = z.object({ variant: z.number().int().min(0).max(9999) })

/** The face each wallet picked: public, so the payer and the payee see the same one. */
@Injectable()
export class AvatarsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** `{ avatars: { [address]: variant } }`; addresses that kept the default are left out. */
  async lookup(q: z.infer<typeof avatarsQuery>) {
    const { rows } = await this.ctx.db.query<{ address: string; variant: number }>('select address, variant from stellar_avatars where address = any($1)', [q.addresses])
    return { avatars: Object.fromEntries(rows.map((r) => [r.address, r.variant])) }
  }

  async set(address: string, b: z.infer<typeof avatarBody>) {
    if (b.variant === 0) await this.ctx.db.query('delete from stellar_avatars where address = $1', [address])
    else
      await this.ctx.db.query(
        `insert into stellar_avatars (address, variant) values ($1, $2) on conflict (address) do update set variant = excluded.variant, updated_at = now()`,
        [address, b.variant],
      )
    return { variant: b.variant }
  }
}
