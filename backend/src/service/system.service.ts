import { Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { InjectCtx } from '../configuration/ctx'
import { ApiError } from '../exception/errors'
import { safeEqual } from '../utils/encoding'
import { metrics } from '../utils/metrics'
import { tickAll } from './workers'
import { resolveName } from './names/names'
import { solPrice } from '../gateway/prices'
import { openapi } from '../configuration/openapi'
import { networkReadiness } from './health.service'

const bearer = (h: string | undefined) => new TextEncoder().encode((h ?? '').replace(/^Bearer /, ''))

/** Small public and operator routes: price, spec, protocol constants, names, cron tick, metrics. */
@Injectable()
export class SystemService {
  private readonly spec = openapi()
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  price() {
    return solPrice(this.ctx)
  }

  openapi() {
    return this.spec
  }

  protocol(network: NetworkName) {
    const ctx = this.ctx
    const n = ctx.chains[network]!.net
    return { network: n.name, programId: n.programId, chainId: n.chainId, rpId: ctx.cfg.WEBAUTHN_RP_ID, usdcMint: n.usdcMint ?? null, domain: 'KLYRO_V1', paymaster: ctx.chains[n.name]!.paymaster?.publicKey.toBase58() ?? null }
  }

  name(name: string) {
    return resolveName(this.ctx, name)
  }

  /** One pass of every background worker, for serverless hosts (Vercel Cron sends Bearer CRON_SECRET). */
  async tick(authorization: string | undefined) {
    const t = this.ctx.cfg.CRON_SECRET
    if (!t || !safeEqual(bearer(authorization), new TextEncoder().encode(t))) throw new ApiError(401, 'unauthorized', 'The cron tick needs CRON_SECRET.')
    return { ran: await tickAll(this.ctx) }
  }

  /** Prometheus text, behind METRICS_TOKEN. */
  async metrics(authorization: string | undefined) {
    const ctx = this.ctx
    const t = ctx.cfg.METRICS_TOKEN
    if (!t || !safeEqual(bearer(authorization), new TextEncoder().encode(t))) throw new ApiError(401, 'unauthorized', 'Metrics need the metrics token.')
    const nets = await networkReadiness(ctx)
    for (const [n, v] of Object.entries(nets)) metrics.gauge('paymaster_balance_lamports', Number(v.paymaster.lamports ?? 0), { network: n })
    const g = (await ctx.db.query(`select
        (select count(*) from relay_jobs where status in ('received','reserved','signed','submitted','unknown'))::int as open_jobs,
        (select count(*) from relay_jobs where status = 'unknown')::int as unknown_jobs,
        (select count(*) from relay_jobs where status in ('failed','expired') and created_at > now() - interval '1 hour')::int as failed_1h,
        (select count(*) from relay_jobs where created_at > now() - interval '1 hour')::int as total_1h,
        (select count(*) from notifications where status in ('pending','failed'))::int as pending_notifications,
        (select count(*) from notifications where status = 'dead')::int as dead_notifications,
        (select count(*) from recovery_requests where status in ('pending','executing'))::int as open_recoveries,
        coalesce(extract(epoch from now() - (select max(received_at) from webhook_events)), -1)::int as webhook_lag_seconds`)).rows[0]
    for (const [k, v] of Object.entries(g)) metrics.gauge(k, Number(v))
    metrics.gauge('relay_failure_rate_1h', g.total_1h ? g.failed_1h / g.total_1h : 0)
    return metrics.render()
  }
}
