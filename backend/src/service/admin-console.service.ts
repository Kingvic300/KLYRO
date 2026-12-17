/** The admin console's reads and actions, as thin calls into service/admin. */
import { Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'
import { analytics, browse, catalog, facets, stats, system, userSummary, type BrowseQuery } from './admin/browse'
import { walletBalances } from './admin/wallet-balances'

@Injectable()
export class AdminConsoleService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  catalog() {
    return { resources: catalog() }
  }

  browse(resource: string, q: BrowseQuery) {
    return browse(this.ctx, resource, q)
  }

  facets(resource: string) {
    return facets(this.ctx, resource)
  }

  /** A wallet's whole picture: profile, counts per table and live balances. */
  async user(address: string) {
    const [summary, holdings] = await Promise.all([userSummary(this.ctx, address), walletBalances(this.ctx, address).catch(() => null)])
    return { ...summary, holdings }
  }

  stats(days: number) {
    return stats(this.ctx, days)
  }

  analytics() {
    return analytics(this.ctx)
  }

  system() {
    return system(this.ctx)
  }

  /** Sends a failed webhook delivery again on the next worker pass. */
  async retryWebhook(id: string) {
    const { rowCount } = await this.ctx.db.query(`update webhook_deliveries set status = 'pending', next_at = now(), last_error = null where id::text = $1 and status <> 'delivered'`, [id])
    if (!rowCount) throw notFound('No undelivered webhook with that id.')
    return { ok: true }
  }

  /** Stops a recurring payment (the wallet owner can schedule it again). */
  async stopRecurring(id: string) {
    const { rowCount } = await this.ctx.db.query(`update stellar_recurring set active = false, session_secret_enc = '', last_error = 'Stopped by Klyro staff.' where id::text = $1 and active`, [id])
    if (!rowCount) throw notFound('No active recurring payment with that id.')
    return { ok: true }
  }
}
