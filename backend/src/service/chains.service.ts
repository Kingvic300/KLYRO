import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import { adapters } from '../chains/adapters'
import { setSwitch, switches } from '../chains/switches'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'

export const switchBody = z.object({ enabled: z.boolean(), reason: z.string().trim().max(200).optional() })

/** What Klyro can do on each chain it runs, and whether staff paused it (docs/MULTICHAIN_PLAN.md §3). */
@Injectable()
export class ChainsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async list() {
    const sw = await switches(this.ctx)
    return {
      chains: adapters(this.ctx).map((a) => {
        const s = sw.get(`${a.chain}:${a.network}`)
        return { ...a.profile, enabled: s?.enabled ?? true, pausedReason: s && !s.enabled ? s.reason : null }
      }),
    }
  }

  /** Staff: pause or resume one chain and network. Recorded in the audit log by the admin interceptor. */
  async setSwitch(chain: string, network: string, i: z.infer<typeof switchBody>, by: string) {
    if (!adapters(this.ctx).some((a) => a.chain === chain && a.network === network)) throw notFound('This deployment does not run that chain and network.')
    await setSwitch(this.ctx, chain, network, i.enabled, i.reason ?? null, by)
    return (await this.list()).chains.find((c) => c.chain === chain && c.network === network)
  }
}
